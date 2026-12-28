// The daily report: every day at 9 PM (India time) the admin gets one email with who enrolled, what each student paid
// (package, course or Fee Payment form), who got a course free, who registered without a course, how many students are
// enrolled in all, and which ambassador referred each one. A course given by Admin is listed but not counted.
//   build(from, to)   the report of a period → { subject, text, html, counts }; reads only, sends nothing
//   runIfDue(now)     sends the report when 9 PM has passed and it was not sent yet
//   start()           checks every minute (server.js)
// Each report covers 9 PM → 9 PM. numberCounters "dailyReportSentUpTo" keeps the 9 PM the last report ended at: a restart
// or a second server never sends it twice, and a report missed while the server was off is sent when it is back.
// Who gets it: DAILY_REPORT_EMAIL (.env, config/env.js). "none" turns it off.
import { Counter, Ambassador, User, StaffMember, LearnerProfile, LearnerEnrollment, LearnerProgress, LearnerSubscription, OnlinePayment, StudentRecord, SkillAssessment } from '../models/index.js';
import { fromFlat } from '../models/flat-fields.js';

const GIVEN = 'Free access (Admin)'; // paymentMethod of a course given by Admin without payment
const NAME = 'dailyReportSentUpTo', HOUR = 21, DAY = 864e5, IST = 5.5 * 36e5; // India has no summer time
const lc = (s) => String(s || '').trim().toLowerCase();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const show = (d, o) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
const when = (d) => (d ? show(d, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const first = (...v) => { for (const x of v) if (x != null && String(x).trim() !== '') return String(x).trim(); return ''; };
const uniq = (a) => [...new Set(a.filter(Boolean))];

// the last 9 PM (India) that has passed
export function lastDue(now = new Date()) {
  const t = +now + IST, today = Math.floor(t / DAY) * DAY + HOUR * 36e5;
  return new Date((t >= today ? today : today - DAY) - IST);
}

export function createDailyReportService({ config, mailer }) {
  // everyone enrolled by now, each person once: a course on the account, a course on the student record, or a payment on
  // the website (also before signing up)
  async function totalEnrolled(to, staffIds) {
    const staff = new Set(staffIds.map(String)), before = { $not: { $gte: to } }; // old records without a date count too
    const [moved, oldList, recorded, paid] = await Promise.all([
      LearnerEnrollment.distinct('userId', { createdAt: before, paymentMethod: { $ne: GIVEN } }),
      LearnerProgress.distinct('userId', { enrollments: { $elemMatch: { paymentMethod: { $ne: GIVEN } } } }), // not moved to learnerEnrollments yet
      StudentRecord.distinct('email', { 'courses.0': { $exists: true }, createdAt: before }),
      OnlinePayment.find({ status: 'paid', completedAt: before }, { userId: 1, email: 1 }).lean(),
    ]);
    const ids = [...moved, ...oldList];
    const accounts = await User.find({ _id: { $in: [...ids, ...paid.map((p) => p.userId)].filter(Boolean) } }, { email: 1 }).lean();
    const mailOf = new Map(accounts.map((u) => [String(u._id), lc(u.email)]));
    for (const p of paid) if (p.userId && p.email && !mailOf.has(String(p.userId))) mailOf.set(String(p.userId), lc(p.email)); // the account was deleted since
    const who = new Set(recorded.map(lc));
    for (const id of ids) if (!staff.has(String(id))) who.add(mailOf.get(String(id)) || String(id));
    for (const p of paid) who.add(lc(p.email) || mailOf.get(String(p.userId)) || String(p.userId || ''));
    who.delete('');
    return who.size;
  }

  async function build(from, to) {
    const span = { $gte: from, $lt: to };
    const [payments, enrolments, joined, staff] = await Promise.all([
      OnlinePayment.find({ status: 'paid', completedAt: span }).sort({ completedAt: 1 }).lean(),
      LearnerEnrollment.find({ createdAt: span }).sort({ createdAt: 1 }).lean(),
      User.find({ createdAt: span }, { email: 1 }).sort({ createdAt: 1 }).lean(),
      StaffMember.find({}, { userId: 1 }).lean(),
    ]);
    const isStaff = new Set(staff.map((s) => String(s.userId)));
    // everyone in the report, by account or (paid before signing up) by email
    const ids = [...payments, ...enrolments].map((x) => x.userId).concat(joined.map((u) => u._id)).filter(Boolean);
    // the Fee Payment form can name another student than the account that paid: the student of the form counts
    const mails = uniq(payments.map((p) => lc(p.email)));
    const users = await User.find({ $or: [{ _id: { $in: ids } }, { email: { $in: mails } }] }, { email: 1, fullName: 1, phone: 1, createdAt: 1, referredBy: 1 }).lean();
    const byId = new Map(users.map((u) => [String(u._id), u])), byMail = new Map(users.map((u) => [lc(u.email), u]));
    const people = new Map();
    // id: the account of a payment or enrolment; it can be deleted since, its records are still one person
    const person = (user, email, id) => {
      const key = String((user && user._id) || id || lc(email) || 'unknown');
      if (!people.has(key)) people.set(key, { user, email: lc(user ? user.email : email), payments: [], enrolments: [] });
      return people.get(key);
    };
    for (const p of payments) {
      const own = byId.get(String(p.userId)), named = byMail.get(lc(p.email));
      const form = p.purpose === 'registration' || p.purpose === 'program';
      person(form ? named || (p.email ? null : own) : own || named, p.email, form && p.email ? null : p.userId).payments.push(p);
    }
    for (const e of enrolments) if (!isStaff.has(String(e.userId))) person(byId.get(String(e.userId)), '', e.userId).enrolments.push(e);
    for (const u of joined) if (!isStaff.has(String(u._id))) person(byId.get(String(u._id)) || u, u.email);

    // the details each student gave anywhere
    const uids = [...people.values()].map((x) => x.user && x.user._id).filter(Boolean), all = uniq([...people.values()].map((x) => x.email));
    const [profiles, assessments, records, packages, ambassadors] = await Promise.all([
      LearnerProfile.find({ userId: { $in: uids } }, { profilePhoto: 0, resumeDetails: 0 }).lean(),
      SkillAssessment.find({ userId: { $in: uids } }).lean(),
      StudentRecord.find({ email: { $in: all } }).lean(),
      LearnerSubscription.find({ orderNumber: { $in: payments.map((p) => p.orderNumber) } }).lean(),
      Ambassador.find({ _id: { $in: users.map((u) => u.referredBy).filter(Boolean) } }, { fullName: 1, ambassadorType: 1 }).lean(),
    ]);
    const mapBy = (list, key) => new Map(list.map((x) => [String(x[key]), x]));
    const P = mapBy(profiles, 'userId'), A = mapBy(assessments, 'userId'), R = mapBy(records, 'email'), S = mapBy(packages, 'orderNumber'), Amb = mapBy(ambassadors, '_id');

    const last = (x) => ['given', 'none'].indexOf(x.kind) + 1; // not counted: after the students enrolled
    const rows = [...people.values()].map((x) => {
      const id = x.user ? String(x.user._id) : '', u = x.user || {}, p = P.get(id) || {}, a = A.get(id) || {}, r = R.get(x.email) || {}, amb = Amb.get(String(u.referredBy));
      const bill = Object.assign({}, ...x.enrolments.map((e) => fromFlat('billing', e)), ...x.payments.map((o) => fromFlat('billing', o)));
      const form = Object.assign({}, ...x.payments.map((o) => fromFlat('registration', o)));
      const paid = x.payments.reduce((n, o) => n + (+o.amount || 0), 0), e0 = x.enrolments.find((e) => +e.amountPaid > 0);
      const pack = x.payments.find((o) => o.purpose === 'package');
      const packName = (o) => (S.get(o.orderNumber) || {}).packageName || String(o.packageCode || '').replace(/^./, (c) => c.toUpperCase());
      const kind = pack ? 'package' : paid > 0 ? 'course' : e0 ? 'before' : x.enrolments.some((e) => e.paymentMethod !== GIVEN) ? 'free' : x.payments.length ? 'course' : x.enrolments.length ? 'given' : 'none';
      const type = { package: `Package${pack ? ' · ' + packName(pack) : ''}`, course: 'Course payment', before: `Paid earlier${e0 && e0.packageName ? ' · ' + e0.packageName + ' package' : ''}`, free: 'Free', given: 'Free access from Admin (not counted)', none: 'Registered only, nothing paid' }[kind];
      return {
        kind, type, paid, by: amb ? amb.fullName : '', at: +new Date(u.createdAt || 0),
        name: first(p.fullName, u.fullName, r.fullName, a.fullName, form.name, bill.name) || '(no name)',
        details: [
          ['Email', x.email], ['Phone', first(p.phone, u.phone, r.phone, a.phone, form.phone, bill.phone)], ['Student ID', r.studentCode],
          ['College', first(p.college, a.institution, r.college, form.college)], ['Qualification', first(a.qualification, p.education)],
          ['Address', uniq([first(p.address, bill.address), first(p.city, a.city, r.city, bill.city), first(p.state, a.state, bill.state), first(p.pinCode, bill.pinCode)]).join(', ')],
          ['Company', first(bill.companyName)], ['GSTIN', first(bill.gstNumber)],
          ['Courses', uniq([...x.enrolments.map((e) => e.courseTitle), ...x.payments.filter((o) => o.purpose !== 'package').map((o) => o.courseTitle)]).join(', ')],
          ...x.payments.map((o) => ['Payment', [rupees(o.amount) + (+o.listPrice > +o.amount ? ` (price ${rupees(o.listPrice)})` : ''), o.purpose === 'package' ? packName(o) + ' package' : o.courseTitle,
            o.paymentMode || o.paymentMethod, o.couponCode && 'coupon ' + o.couponCode, when(o.completedAt), 'order ' + o.orderNumber, o.trackingId && 'CCAvenue ref ' + o.trackingId].filter(Boolean).join(' · ')]),
          ['Invoice', uniq(x.enrolments.map((e) => e.invoiceNumber).concat(x.payments.map((o) => (S.get(o.orderNumber) || {}).invoiceNumber))).join(', ')],
          ['Joined through', amb && `${amb.fullName} (${amb.ambassadorType} ambassador)`],
          ['Registered on', u.createdAt ? show(u.createdAt, { day: 'numeric', month: 'short', year: 'numeric' }) : 'No account (not signed up yet, or deleted)'],
        ].filter(([, v]) => v),
      };
    }).sort((a, b) => last(a) - last(b) || b.paid - a.paid || b.at - a.at); // highest payment first, then given by Admin, "registered only" last

    const n = (k) => rows.filter((x) => x.kind === k).length, sum = (f) => payments.filter(f).reduce((t, p) => t + (+p.amount || 0), 0);
    const counts = { enrolled: rows.length - n('none') - n('given'), package: n('package'), course: n('course'), before: n('before'), free: n('free'), registeredOnly: n('none'),
      total: sum(() => true), allTime: await totalEnrolled(to, staff.map((s) => s.userId)), packageTotal: sum((p) => p.purpose === 'package'), courseTotal: sum((p) => p.purpose !== 'package') };
    const date = show(to - 1, { day: 'numeric', month: 'short', year: 'numeric' });
    // new students per ambassador, most first; shown only when an ambassador referred someone
    const byAmb = new Map();
    for (const x of rows) if (x.by && !last(x)) byAmb.set(x.by, [...(byAmb.get(x.by) || []), x]);
    const team = [...byAmb].map(([name, list]) => [name, list.length, list.reduce((t, x) => t + x.paid, 0), list.map((x) => x.name).join(', ')])
      .sort((a, b) => b[1] - a[1]);
    const summary = [['New students enrolled', counts.enrolled], ['Total students enrolled so far', counts.allTime], ['Total paid', rupees(counts.total)], ['Paid for a package', `${counts.package} (${rupees(counts.packageTotal)})`],
      ['Paid for a course', `${counts.course} (${rupees(counts.courseTotal)})`], ['Free', counts.free], ...(counts.before ? [['Course opened, paid earlier', counts.before]] : []), ['Registered only, nothing paid', counts.registeredOnly]];
    const period = `${when(from)} to ${when(to)}`, none = 'No enrolments, payments or new registrations in this period.';
    const text = [`InGage daily report, ${date}`, period, '', ...summary.map(([k, v]) => `${k}: ${v}`), '',
      ...(team.length ? ['Referred by ambassadors', ...team.map(([who, c, money, names]) => `${who}: ${c} enrolled, ${rupees(money)} (${names})`), ''] : []),
      ...(rows.length ? rows.flatMap((x, i) => [`${i + 1}. ${x.name}: ${x.type}${x.paid ? ', ' + rupees(x.paid) : ''}`, ...x.details.map(([k, v]) => `   ${k}: ${v}`), '']) : [none])].join('\n');
    const tr = (k, v) => `<tr><td style="padding:3px 14px 3px 0;color:#5b6780;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`;
    const cell = (v, css = '') => `<td style="padding:7px 12px 7px 0;border-bottom:1px solid #dde5f0;vertical-align:top;${css}">${esc(v)}</td>`;
    const html = `<div style="font:14px/1.5 Arial,sans-serif;color:#0f1b33;max-width:680px"><h2 style="margin:0">Daily report, ${esc(date)}</h2><p style="margin:2px 0 14px;color:#5b6780">${esc(period)}</p>`
      + `<table style="border-collapse:collapse;margin:0 0 18px;font-size:15px">${summary.map(([k, v]) => tr(k, v)).join('')}</table>`
      + (team.length ? `<h3 style="margin:0 0 6px;font-size:16px">Referred by ambassadors</h3><table style="border-collapse:collapse;width:100%;margin:0 0 20px;font-size:14px"><tr>${['Ambassador', 'Enrolled', 'Paid', 'Students'].map((t) => cell(t, 'color:#5b6780;font-size:13px')).join('')}</tr>${team.map(([who, c, money, names]) => `<tr>${cell(who, 'font-weight:bold')}${cell(c)}${cell(rupees(money))}${cell(names)}</tr>`).join('')}</table>` : '')
      + (rows.map((x) => `<div style="border:1px solid #dde5f0;border-radius:8px;padding:12px 14px;margin:0 0 12px"><b style="font-size:16px">${esc(x.name)}</b><br><span style="color:${x.paid ? '#17692a' : '#5b6780'};font-weight:bold">${esc(x.type)}${x.paid ? ' · ' + rupees(x.paid) : ''}</span>`
        + `<table style="border-collapse:collapse;margin-top:6px;font-size:14px">${x.details.map(([k, v]) => tr(k, v)).join('')}</table></div>`).join('') || `<p>${none}</p>`) + '</div>';
    return { subject: `Daily report ${date}: ${counts.enrolled} enrolled, ${rupees(counts.total)} paid, ${counts.free} free`, text, html, counts };
  }

  async function send(from, to) {
    const { counts, ...mail } = await build(from, to);
    await mailer.send({ to: config.dailyReportTo, ...mail });
    return counts;
  }

  // → 'sent' | 'first' (nothing sent before: the next 9 PM is the first report) | 'not-due' | 'taken' (another server sends it)
  async function runIfDue(now = new Date()) {
    const due = lastDue(now), last = await Counter.findOne({ name: NAME }).lean();
    if (!last) {
      await Counter.updateOne({ name: NAME }, { $setOnInsert: { value: +due } }, { upsert: true });
      return 'first';
    }
    if (last.value >= +due) return 'not-due';
    // claimed before sending, so two servers cannot both send it
    if (!(await Counter.updateOne({ name: NAME, value: last.value }, { $set: { value: +due } })).modifiedCount) return 'taken';
    try { await send(new Date(last.value), due); } catch (e) {
      await Counter.updateOne({ name: NAME, value: +due }, { $set: { value: last.value } }); // not sent: tried again
      throw e;
    }
    return 'sent';
  }

  function start(log = console.log) {
    if (!config.dailyReportTo || !config.smtpUrl) { log('Daily report email is off (needs SMTP_URL, and DAILY_REPORT_EMAIL not "none").'); return null; }
    let busy = false, waitUntil = 0;
    const tick = async () => {
      if (busy || Date.now() < waitUntil) return;
      busy = true;
      try { if ((await runIfDue()) === 'sent') log('[daily-report] sent to ' + config.dailyReportTo); } catch (e) {
        waitUntil = Date.now() + 5 * 60000; // the mail server or the database is not answering: again in 5 minutes
        log(`[daily-report] NOT sent, trying again in 5 minutes: ${e && (e.code || '')} ${e && e.message}`);
      } finally { busy = false; }
    };
    tick();
    const t = setInterval(tick, 60000);
    t.unref();
    return t;
  }

  return { build, send, runIfDue, start };
}
