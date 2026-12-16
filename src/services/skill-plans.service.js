// Skill assessment → skill report → yearly package, for signed-in learners (learning portal → Dashboard).
//   skillAssessments      each attempt: answers, scores, report (the right answers are checked here, never in the browser)
//   subscriptionPackages  Bronze … Platinum (price, skill credit, how many courses, 1 year), kept in step with STANDARD_PACKAGES
//   learnerSubscriptions  a package bought: pending (Scan QR, waiting for Admin) → active (1 year) → expired
// A package is paid by Scan QR (Admin → QR payments approves it; the server then starts the year) or CCAvenue
// (payment.service calls activate). The learner picks the package's courses before paying (recommended ones first); they open
// when the payment is confirmed, and any places left are filled later one by one (unlock). Each course becomes an enrolment
// like a paid course, paymentMethod "Package · Gold", until the package's course limit is reached.
import { ApiError } from '../utils/api-error.js';
import { toObjectId } from '../utils/ids.js';
import { SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SubscriptionPackage, STANDARD_PACKAGES, PACKAGE_PRICING_VERSION, LearnerSubscription, QrPayment, Course, LearnerProgress } from '../models/index.js';
import { PORTAL_COURSE, flagsOff } from '../models/course.model.js';
import { addEnrollment, hasEnrollment } from '../models/learner-enrollments.js';
import { nextInvoiceNumber } from './invoice-number.js';
import { PROFILE, AREAS, QUALIFICATIONS, GENDERS, areaOf, shown, questionsForBrowser } from './assessment-questions.js';

// what a learner pays for a package: the effective value = price − skill credit
export const toPay = (p) => p.effectiveValue ?? p.price - (p.skillCredit || 0);

export const PACKAGE_COURSE_BASE = 9000000;   // upiQrPayments.courseNumber of a package payment: 9000000 + sortOrder
const DAY = 86400e3;
const levelOf = (p) => (p >= 70 ? 'Advanced' : p >= 40 ? 'Intermediate' : 'Beginner');
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
// the learner's personal details (pre-assessment step 1): checked here, never trusted from the browser as sent
export function personalOf(p = {}) {
  const fullName = clip(p.fullName, 80).replace(/\s+/g, ' '), phone = String(p.phone || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (fullName.length < 2) throw new ApiError(400, 'Please enter your full name.', 'bad_request');
  if (!/^[6-9]\d{9}$/.test(phone)) throw new ApiError(400, 'Please enter a valid 10-digit mobile number.', 'bad_request');
  const city = clip(p.city, 60), state = clip(p.state, 60), institution = clip(p.institution, 120), qualification = clip(p.qualification, 40);
  if (!city) throw new ApiError(400, 'Please enter your city.', 'bad_request');
  if (!QUALIFICATIONS.includes(qualification)) throw new ApiError(400, 'Please choose your highest qualification.', 'bad_request');
  const year = p.passingYear === '' || p.passingYear == null ? null : parseInt(p.passingYear, 10);
  if (year !== null && !(year >= 1970 && year <= new Date().getFullYear() + 6)) throw new ApiError(400, 'Please enter a valid year of passing.', 'bad_request');
  const gender = GENDERS.includes(clip(p.gender, 30)) ? clip(p.gender, 30) : null;
  return { fullName, phone, gender, city, state: state || null, qualification, institution: institution || null, passingYear: year };
}

// portal courses a learner can buy or open now
const onSale = (nums) => Course.find({ courseNumber: { $in: nums }, isDeleted: { $ne: true }, fee: { $gt: 0 }, ...flagsOff('isHidden', 'comingSoon'), ...PORTAL_COURSE }, { courseNumber: 1, title: 1, fee: 1 }).lean();

export function createSkillPlansService({ auth } = {}) {
  /* ---------- skill assessment ---------- */
  async function submit(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    if (auth && auth.limit && !(await auth.limit('skills:' + ctx.uid, 20, 3600))) throw new ApiError(429, 'Too many attempts. Please try again later.', 'rate_limited');
    // one time only: the report is kept, the assessment is not taken again
    if (await SkillAssessment.exists({ userId: toObjectId(ctx.uid) })) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
    const personal = personalOf(body.personal || {});
    const profile = {};
    for (const p of PROFILE) {
      const v = clip((body.profile || {})[p.code], 80);
      if (!p.options.includes(v)) throw new ApiError(400, 'Please answer: ' + p.text, 'bad_request');
      profile[p.code] = v;
    }
    const areas = [...new Set((Array.isArray(body.areas) ? body.areas : []).map(String))].filter(areaOf);
    if (!areas.length || areas.length > 3) throw new ApiError(400, 'Choose 1 to 3 skill areas.', 'bad_request');
    const given = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const rated = body.selfRatings && typeof body.selfRatings === 'object' ? body.selfRatings : {};
    const answers = [], scores = [], selfRatings = {};
    for (const area of areas) {
      const a = areaOf(area), rating = Math.min(5, Math.max(1, Math.round(+rated[area] || 1)));
      selfRatings[area] = rating;
      let correct = 0;
      a.questions.forEach((_, i) => {
        const q = shown(area, i), chosen = Number.isInteger(+given[q.code]) && given[q.code] !== '' && given[q.code] !== null ? +given[q.code] : null;
        const ok = chosen === q.right;
        if (ok) correct++;
        answers.push({ questionCode: q.code, area, chosen, correct: ok });
      });
      const known = Math.round((correct / a.questions.length) * 100);
      // the score: 80% what was answered right, 20% how the learner rates themself
      const percent = Math.round(known * 0.8 + ((rating - 1) / 4) * 100 * 0.2);
      scores.push({ area, title: a.title, icon: a.icon, correct, total: a.questions.length, knowledgePercent: known, selfRating: rating, percent, level: levelOf(percent) });
    }
    const overallPercent = Math.round(scores.reduce((s, x) => s + x.percent, 0) / scores.length);
    const recommendedCourses = await recommend(scores);
    const recommendedPackage = await packageFor(recommendedCourses.length);
    // flat documents (no objects inside): the assessment, then one row per area score and one per answer
    const now = new Date(), userId = toObjectId(ctx.uid), email = ctx.email || null;
    const doc = { userId, email, ...personal, stage: profile.stage || null, goal: profile.goal || null, hours: profile.hours || null, areas,
      overallPercent, overallLevel: levelOf(overallPercent), recommendedCourseNumbers: recommendedCourses.map((c) => c.courseNumber), recommendedPackage, createdAt: now };
    let r;
    try { r = await SkillAssessment.collection.insertOne(doc); } catch (e) {
      if (e && e.code === 11000) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
      throw e;
    }
    const assessmentId = r.insertedId;
    const scoreRows = scores.map((x, i) => ({ assessmentId, userId, email, area: x.area, areaTitle: x.title, position: i + 1, correct: x.correct, total: x.total,
      knowledgePercent: x.knowledgePercent, selfRating: x.selfRating, percent: x.percent, level: x.level, createdAt: now }));
    await SkillAssessmentScore.collection.insertMany(scoreRows);
    await SkillAssessmentAnswer.collection.insertMany(answers.map((a) => ({ assessmentId, userId, area: a.area, questionCode: a.questionCode, chosen: a.chosen, correct: a.correct, createdAt: now })));
    return report({ ...doc, _id: assessmentId }, scoreRows, recommendedCourses);
  }
  // courses of the chosen areas that are on sale, weakest area first; a beginner starts with the area's first courses
  async function recommend(scores) {
    const want = [...scores].sort((a, b) => a.percent - b.percent).flatMap((s) => {
      const list = areaOf(s.area).courses, n = s.level === 'Beginner' ? 2 : s.level === 'Intermediate' ? 3 : list.length;
      return (s.level === 'Advanced' ? list.slice().reverse() : list).slice(0, n).map((courseNumber) => ({ courseNumber, area: s.area }));
    });
    const nums = [...new Set(want.map((x) => x.courseNumber))];
    const found = await onSale(nums);
    const byN = new Map(found.map((c) => [c.courseNumber, c])), seen = new Set();
    return want.filter((x) => byN.has(x.courseNumber) && !seen.has(x.courseNumber) && seen.add(x.courseNumber))
      .slice(0, 8).map((x) => ({ courseNumber: x.courseNumber, title: byN.get(x.courseNumber).title, area: x.area, fee: byN.get(x.courseNumber).fee || null }));
  }
  async function packageFor(n) {
    const list = await packages();
    const fit = list.find((p) => p.courseLimit == null || p.courseLimit >= Math.max(1, n));
    return (fit || list[list.length - 1] || {}).packageCode || null;
  }
  // the report the dashboard shows, put together from the flat documents
  const PERSONAL = ['fullName', 'phone', 'gender', 'city', 'state', 'qualification', 'institution', 'passingYear'];
  const report = (d, scoreRows = [], courses = []) => d && ({ id: String(d._id), createdAt: d.createdAt,
    personal: Object.fromEntries(PERSONAL.map((k) => [k, d[k] ?? null])), profile: { stage: d.stage, goal: d.goal, hours: d.hours }, areas: d.areas,
    scores: [...scoreRows].sort((a, b) => a.position - b.position).map((x) => ({ area: x.area, title: x.areaTitle, icon: (areaOf(x.area) || {}).icon || '', correct: x.correct, total: x.total,
      knowledgePercent: x.knowledgePercent, selfRating: x.selfRating, percent: x.percent, level: x.level })),
    overallPercent: d.overallPercent, overallLevel: d.overallLevel, recommendedCourses: courses, recommendedPackage: d.recommendedPackage });
  // recommended course numbers → title and fee as they are now (a hidden or deleted course is left out)
  async function coursesFor(d) {
    const nums = d.recommendedCourseNumbers || [];
    if (!nums.length) return [];
    const found = await onSale(nums);
    const byN = new Map(found.map((c) => [c.courseNumber, c]));
    const areaFor = (n) => (d.areas || []).find((a) => (areaOf(a) || { courses: [] }).courses.includes(n)) || null;
    return nums.filter((n) => byN.has(n)).map((n) => ({ courseNumber: n, title: byN.get(n).title, area: areaFor(n), fee: byN.get(n).fee || null }));
  }
  async function full(d) {
    if (!d) return null;
    const [rows, courses] = await Promise.all([SkillAssessmentScore.find({ assessmentId: d._id }).lean(), coursesFor(d)]);
    return report(d, rows, courses);
  }
  async function latest(ctx) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const d = await SkillAssessment.findOne({ userId: toObjectId(ctx.uid) }).lean();
    return { report: await full(d) };
  }
  async function questions(ctx) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    return questionsForBrowser();
  }

  /* ---------- packages ---------- */
  let seeded = false;
  const pkView = (p) => ({ packageCode: p.packageCode, name: p.name, price: p.price, skillCredit: p.skillCredit || 0, effectiveValue: toPay(p),
    courseLimit: p.courseLimit ?? null, durationDays: p.durationDays || 365, color: p.color || null, sortOrder: p.sortOrder });
  async function packages() {
    if (!seeded) {
      for (const p of STANDARD_PACKAGES) {
        const now = new Date();
        await SubscriptionPackage.updateOne({ packageCode: p.packageCode }, { $setOnInsert: { packageCode: p.packageCode, createdAt: now } }, { upsert: true });
        // once per pricing version: the prices and packages above replace what the database had
        await SubscriptionPackage.updateOne({ packageCode: p.packageCode, pricingVersion: { $ne: PACKAGE_PRICING_VERSION } },
          { $set: { ...p, pricingVersion: PACKAGE_PRICING_VERSION, updatedAt: now } });
      }
      seeded = true;
    }
    const list = await SubscriptionPackage.find({ isActive: { $ne: false } }).sort({ sortOrder: 1 }).lean();
    return list.map(pkView);
  }
  async function packageOf(code) {
    const p = (await packages()).find((x) => x.packageCode === String(code || '').toLowerCase());
    if (!p) throw new ApiError(400, 'Choose a package.', 'bad_request');
    return p;
  }
  // a payment already made for a package that is no longer sold still starts it
  async function anyPackageOf(code) {
    await packages();
    const p = await SubscriptionPackage.findOne({ packageCode: String(code || '').toLowerCase() }).lean();
    if (!p) throw new ApiError(400, 'Choose a package.', 'bad_request');
    return pkView(p);
  }
  const subView = (s) => ({ id: String(s._id), packageCode: s.packageCode, packageName: s.packageName, price: s.price, skillCredit: s.skillCredit || 0, effectiveValue: s.effectiveValue ?? (s.price || 0) - (s.skillCredit || 0), amountPaid: s.amountPaid ?? null,
    courseLimit: s.courseLimit ?? null, coursesUnlocked: s.coursesUnlocked || [], status: s.status, paymentMethod: s.paymentMethod || null,
    chosenCourses: s.chosenCourses || [], paymentReference: s.paymentReference || null, invoiceNumber: s.invoiceNumber || null, startsOn: s.startsOn || null, endsOn: s.endsOn || null, createdAt: s.createdAt });
  // the learner's packages, newest first; a year that has ended is marked expired here
  async function mine(ctx) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const uid = toObjectId(ctx.uid);
    await LearnerSubscription.updateMany({ userId: uid, status: 'active', endsOn: { $lte: new Date() } }, { $set: { status: 'expired', updatedAt: new Date() } });
    const list = await LearnerSubscription.find({ userId: uid }).sort({ createdAt: -1 }).limit(20).lean();
    const active = list.find((s) => s.status === 'active');
    return { packages: await packages(), subscriptions: list.map(subView), active: active ? subView(active) : null, pending: list.some((s) => s.status === 'pending') };
  }

  // Scan QR: the payment waits in Admin → QR payments (as a course payment does); approving it starts the year
  async function payByQr(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const p = await packageOf(body.packageCode), uid = toObjectId(ctx.uid);
    const chosen = await pickCourses(uid, body.courses, p);
    const utr = String(body.upiReference || '').replace(/\s/g, '');
    if (!/^\d{12}$/.test(utr)) throw new ApiError(400, 'Enter the 12-digit UPI transaction ID (UTR) from your payment app.', 'bad_request');
    if (await LearnerSubscription.exists({ userId: uid, status: 'pending' })) throw new ApiError(409, 'You already have a package payment under verification.', 'pending');
    if (await QrPayment.exists({ upiReference: utr })) throw new ApiError(409, 'This UTR has already been submitted.', 'duplicate_utr');
    const now = new Date(), billing = body.billing && typeof body.billing === 'object' ? JSON.parse(JSON.stringify(body.billing).slice(0, 4000)) : {};
    let qr;
    try {
      qr = await QrPayment.create({ userId: uid, email: ctx.email, courseNumber: PACKAGE_COURSE_BASE + (p.sortOrder || 0), courseTitle: p.name + ' package',
        packageCode: p.packageCode, amount: toPay(p), skillCredit: p.skillCredit, effectiveValue: p.effectiveValue, upiReference: utr, billing, status: 'pending', submittedAt: now });
    } catch (e) {
      if (e && e.code === 11000) throw new ApiError(409, 'This UTR has already been submitted.', 'duplicate_utr');
      throw e;
    }
    const s = { userId: uid, email: ctx.email, packageCode: p.packageCode, packageName: p.name, price: p.price, skillCredit: p.skillCredit, effectiveValue: p.effectiveValue, amountPaid: toPay(p), courseLimit: p.courseLimit,
      coursesUnlocked: [], chosenCourses: chosen, status: 'pending', paymentMethod: 'UPI (QR)', paymentReference: utr, qrPaymentId: qr._id, createdAt: now, updatedAt: now };
    const r = await LearnerSubscription.collection.insertOne(s);
    return { subscription: subView({ ...s, _id: r.insertedId }) };
  }
  // the courses a learner picks before paying for a package (recommended ones first in the portal): each must be a course
  // that can be opened with a package and that the learner does not have yet, and no more than the package allows
  async function pickCourses(userId, list, p) {
    if (list == null) return [];
    if (!Array.isArray(list)) throw new ApiError(400, 'Choose your courses again.', 'bad_request');
    const nums = [...new Set(list.map((x) => parseInt(x, 10)))];
    if (nums.some((n) => !(n > 0)) || nums.length > 100) throw new ApiError(400, 'Choose your courses again.', 'bad_request');
    if (p.courseLimit != null && nums.length > p.courseLimit) throw new ApiError(400, `The ${p.name} package opens ${p.courseLimit} course${p.courseLimit === 1 ? '' : 's'}. Choose up to ${p.courseLimit}.`, 'too_many_courses');
    if (!nums.length) return [];
    const ok = new Map((await onSale(nums)).map((c) => [c.courseNumber, c]));
    const bad = nums.find((n) => !ok.has(n));
    if (bad) throw new ApiError(400, 'One of the courses you chose cannot be opened with a package. Please choose again.', 'bad_course');
    for (const n of nums) if (await hasEnrollment(userId, n)) throw new ApiError(409, `You already have ${ok.get(n).title}. Choose another course.`, 'already_enrolled');
    return nums;
  }
  const openable = (c) => !!c && !c.isHidden && !c.comingSoon && c.fee > 0;

  // a paid package (CCAvenue, or a Scan QR payment Admin approved): the year starts now, and the courses chosen before
  // paying open at once (one that cannot open any more, e.g. bought meanwhile, is skipped; the learner picks another later)
  async function activate(args) {
    const s = await startPackage(args);
    const want = args.courses && args.courses.length ? args.courses : s.chosenCourses || [];
    let sub = s;
    for (const n of want) {
      try { sub = (await openWithPackage(s._id, n)).sub; } catch (e) { if (!e || !e.status || e.status >= 500) throw e; }
    }
    return sub;
  }
  async function startPackage({ userId, email, packageCode, amountPaid, paymentMethod, paymentReference, orderNumber, qrPaymentId }) {
    const p = await anyPackageOf(packageCode), now = new Date();
    const set = { status: 'active', amountPaid: amountPaid ?? toPay(p), paymentMethod, paymentReference: paymentReference || null, invoiceNumber: await nextInvoiceNumber(),
      startsOn: now, endsOn: new Date(now.getTime() + (p.durationDays || 365) * DAY), updatedAt: now };
    if (qrPaymentId) {
      // once per payment: approving it again changes nothing
      const s = await LearnerSubscription.findOneAndUpdate({ qrPaymentId, status: { $in: ['pending', 'rejected'] } }, { $set: set }, { returnDocument: 'after', lean: true });
      if (s) return s;
      const had = await LearnerSubscription.findOne({ qrPaymentId }).lean();
      if (had) return had;
    }
    const doc = { userId: toObjectId(String(userId)), email, packageCode: p.packageCode, packageName: p.name, price: p.price, skillCredit: p.skillCredit, effectiveValue: p.effectiveValue, courseLimit: p.courseLimit, coursesUnlocked: [], orderNumber: orderNumber || null,
      qrPaymentId: qrPaymentId || null, createdAt: now, ...set };
    const r = await LearnerSubscription.collection.insertOne(doc);
    return { ...doc, _id: r.insertedId };
  }
  // Admin approved or rejected a payment in QR payments: a package payment starts (or ends) its subscription
  async function qrDecided(qrDocs) {
    for (const q of qrDocs) {
      if (!q || !q.packageCode) continue;
      if (q.status === 'approved') await activate({ userId: q.userId, email: q.email, packageCode: q.packageCode, amountPaid: q.amount, paymentMethod: 'UPI (QR)', paymentReference: q.upiReference, qrPaymentId: q._id });
      else if (q.status === 'rejected') await LearnerSubscription.updateOne({ qrPaymentId: q._id, status: 'pending' }, { $set: { status: 'rejected', updatedAt: new Date() } });
    }
  }

  // open a course with the active package: an enrolment, as for a paid course
  async function unlock(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const uid = toObjectId(ctx.uid), n = parseInt(body.courseNumber, 10), now = new Date();
    const s = await LearnerSubscription.findOne({ userId: uid, status: 'active', endsOn: { $gt: now } }).sort({ endsOn: -1 }).lean();
    if (!s) throw new ApiError(403, 'You need an active package to open courses this way.', 'no_package');
    const { sub, course } = await openWithPackage(s._id, n);
    return { courseNumber: n, title: course.title, subscription: subView(sub) };
  }
  // one course into an active package: an enrolment like a paid course (used by unlock and when a package is paid)
  async function openWithPackage(subId, n) {
    const now = new Date(), s = await LearnerSubscription.findOne({ _id: subId, status: 'active' }).lean();
    if (!s) throw new ApiError(403, 'You need an active package to open courses this way.', 'no_package');
    const uid = s.userId;
    const c = n > 0 ? await Course.findOne({ courseNumber: n, isDeleted: { $ne: true }, ...PORTAL_COURSE }).lean() : null;
    if (!openable(c)) throw new ApiError(400, 'This course cannot be opened with a package yet.', 'bad_course');
    if (await hasEnrollment(uid, n)) throw new ApiError(409, 'You already have this course.', 'already_enrolled');
    // take a place in the package (the limit is checked in the same step, so two clicks cannot pass it)
    const room = s.courseLimit == null ? {} : { $expr: { $lt: [{ $size: { $ifNull: ['$coursesUnlocked', []] } }, s.courseLimit] } };
    const took = await LearnerSubscription.findOneAndUpdate({ _id: s._id, status: 'active', coursesUnlocked: { $ne: n }, ...room },
      { $push: { coursesUnlocked: n }, $set: { updatedAt: now } }, { returnDocument: 'after', lean: true });
    if (!took) throw new ApiError(409, `Your ${s.packageName} package has no courses left (${s.courseLimit}). Choose a bigger package to open more.`, 'package_full');
    try {
      await LearnerProgress.updateOne({ userId: uid }, { $set: { updatedAt: now }, $setOnInsert: { lmsData: {} } }, { upsert: true });
      await addEnrollment(uid, { courseNumber: n, courseTitle: c.title || '', transactionId: s.paymentReference || String(s._id), invoiceNumber: s.invoiceNumber || '',
        orderNumber: s.orderNumber || '', enrolledOn: now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }), completedLessons: [], amountPaid: 0,
        listPrice: c.fee, couponCode: '', paymentMethod: 'Package · ' + s.packageName, packageCode: s.packageCode, packageEndsOn: s.endsOn, billing: {} });
    } catch (e) {
      await LearnerSubscription.updateOne({ _id: s._id }, { $pull: { coursesUnlocked: n } });
      throw e;
    }
    return { sub: took, course: c };
  }

  /* ---------- Admin ---------- */
  async function staffList(q = {}) {
    const lim = Math.min(500, Math.max(1, parseInt(q.limit, 10) || 200));
    const [assessments, subscriptions] = await Promise.all([
      SkillAssessment.find({}).sort({ createdAt: -1 }).limit(lim).lean(),
      LearnerSubscription.find({}).sort({ createdAt: -1 }).limit(lim).lean(),
    ]);
    const rows = await SkillAssessmentScore.find({ assessmentId: { $in: assessments.map((d) => d._id) } }).lean();
    const by = new Map();
    for (const x of rows) { const k = String(x.assessmentId); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
    return { assessments: assessments.map((d) => ({ email: d.email, ...report(d, by.get(String(d._id)) || [], (d.recommendedCourseNumbers || []).map((n) => ({ courseNumber: n }))) })), subscriptions: subscriptions.map((s) => ({ email: s.email, ...subView(s) })) };
  }

  return { questions, submit, latest, packages, mine, pickCourses, payByQr, activate, qrDecided, unlock, staffList };
}

export { AREAS };
