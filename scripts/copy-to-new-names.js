// Copy everything from the old database (snake_case names, text ids) into the new one (clear camelCase names,
// ObjectIds). The old database is only read, never changed, so it stays as a backup.
//   npm run copy-db                              ingage → the database in MONGODB_DB (ingageEdutech)
//   npm run copy-db -- --from ingage_qa --to ingageEdutechQa
//   add --force to empty the new database first (only when it was filled by an earlier copy)
// Everyone keeps their account and password; people who were signed in log in once more.
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { contentToDb, enrollmentsToDb } from './old-names.js';
import { splitParts, saveParts } from '../src/models/course-parts.js';
import { ObjectId, isObjectIdText } from '../src/utils/ids.js';

loadDotEnv();
const config = readConfig();
const arg = (name, def) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def; };
const FROM = arg('--from', 'ingage');
const TO = arg('--to', config.dbName);
const FORCE = process.argv.includes('--force');
if (!FROM || !TO || FROM === TO) { console.error('Give two different databases: --from <old> --to <new>'); process.exit(1); }

const { conn } = await connect(config.mongoUri, TO);
const client = conn.getClient();
const src = client.db(FROM), dst = client.db(TO);
const count = {};

try {
  const old = new Set((await src.listCollections().toArray()).map((c) => c.name));
  if (!old.has('users')) throw new Error(`Database "${FROM}" has no users collection: nothing to copy.`);
  if (await dst.collection('users').estimatedDocumentCount()) {
    if (!FORCE) throw new Error(`Database "${TO}" already has accounts. Add --force to empty it and copy again.`);
    for (const c of await dst.listCollections().toArray()) await dst.collection(c.name).deleteMany({});
  }
  const all = async (name) => (old.has(name) ? src.collection(name).find({}).toArray() : []);
  const put = async (name, docs) => { count[name] = docs.length; if (docs.length) await dst.collection(name).insertMany(docs, { ordered: false }); };

  // ids: every old text user id → a new ObjectId (also used inside file paths)
  const users = await all('users');
  const userIds = new Map(users.map((u) => [String(u._id), isObjectIdText(String(u._id)) ? new ObjectId(String(u._id)) : new ObjectId()]));
  const uid = (v) => (v == null ? null : userIds.get(String(v)) || (isObjectIdText(String(v)) ? new ObjectId(String(v)) : null));
  const swapUser = (path) => { const [first, ...rest] = String(path || '').split('/'); const n = userIds.get(first); return n && rest.length ? [String(n), ...rest].join('/') : path; };
  const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  const extras = (doc, known) => Object.fromEntries(Object.entries(doc).filter(([k]) => !known.includes(k)).map(([k, v]) => [camel(k), v]));

  await put('users', users.map((u) => {
    const { full_name: fullName, phone } = u.user_metadata || {};
    return {
      _id: userIds.get(String(u._id)), email: u.email, passwordHash: u.password_hash || null,
      fullName: fullName || null, phone: phone || null,
      signInMethod: (u.app_metadata && u.app_metadata.provider) || 'email',
      linkedAccounts: (u.identities || []).map((i) => ({ provider: i.provider, providerUserId: i.id || null, linkedAt: i.created_at || null })),
      emailConfirmedAt: u.email_confirmed_at || null, lastSignInAt: u.last_sign_in_at || null, createdAt: u.created_at || null,
    };
  }));

  await put('staffMembers', (await all('staff')).filter((s) => uid(s._id)).map((s) => ({ userId: uid(s._id), role: s.role, createdAt: s.created_at || null })));

  const PROFILE = ['_id', 'email', 'full_name', 'phone', 'college', 'city', 'avatar', 'situation', 'goal', 'hours_per_week', 'education', 'resume_path', 'resume_name', 'resume_fields', 'updated_at'];
  // answers given at sign-up were kept with the account; they belong to the profile
  const atSignup = new Map(users.map((u) => [String(u._id), (u.user_metadata && u.user_metadata.pf) || {}]));
  await put('learnerProfiles', (await all('profiles')).filter((p) => uid(p._id)).map((p) => {
    const s = atSignup.get(String(p._id)) || {};
    const d = {
      userId: uid(p._id), email: p.email ?? null, fullName: p.full_name ?? null, phone: p.phone ?? null, college: p.college ?? null, city: p.city ?? null,
      profilePhoto: p.avatar ?? null, currentSituation: p.situation ?? s.situation ?? null, careerGoal: p.goal ?? s.goal ?? null, hoursPerWeek: p.hours_per_week ?? s.hours_per_week ?? null,
      education: p.education ?? s.education ?? null, updatedAt: p.updated_at || null, ...extras(p, PROFILE),
    };
    if (p.resume_path || p.resume_name || p.resume_fields) Object.assign(d, { resumeFilePath: p.resume_path ? swapUser(p.resume_path) : null, resumeFileName: p.resume_name ?? null, resumeDetails: p.resume_fields ?? null });
    return d;
  }));

  await put('learnerProgress', (await all('learner_state')).filter((s) => uid(s._id)).map((s) => ({
    userId: uid(s._id), enrollments: enrollmentsToDb(s.enrollments || {}), lmsData: s.lms || {}, updatedAt: s.updated_at || null,
  })));

  await put('learnerQuestions', (await all('doubts')).map((d) => {
    const q = { questionNumber: d._id, userId: uid(d.user_id), courseName: d.course ?? null, question: d.question, askedFrom: d.source || 'chat', askedAt: d.created_at || null };
    if (d.answer || d.answered_at || d.answered_by) Object.assign(q, { answerText: d.answer ?? null, answeredBy: uid(d.answered_by), answeredAt: d.answered_at || null });
    return q;
  }));

  // courses: one flat document each; modules, lessons, quiz questions and capstones in their own collections
  const courseParts = [];
  await put('courses', (await all('site_courses')).map((c) => {
    const _id = new ObjectId(), { course, parts } = splitParts(contentToDb(c.data || {}), _id, c._id);
    courseParts.push([_id, parts]);
    return { _id, courseNumber: c._id, ...course, isDeleted: !!c.deleted, isBuiltIn: !!c.builtin, updatedAt: c.updated_at || null, updatedBy: uid(c.updated_by) };
  }));
  for (const [id, parts] of courseParts) await saveParts(id, parts);

  await put('upiQrPayments', (await all('payment_requests')).map((r) => {
    const d = {
      userId: uid(r.user_id), email: r.email, courseNumber: r.course, courseTitle: r.course_title ?? null, amount: r.amount,
      upiReference: r.utr, billing: r.bill || {}, status: r.status, submittedAt: r.created_at || null,
    };
    if (r.decided_at || r.decided_by || r.note) Object.assign(d, { decidedBy: uid(r.decided_by), decidedAt: r.decided_at || null, decisionNote: r.note ?? null });
    return d;
  }));

  // website forms first: program payments point at them
  const formIds = new Map();
  const forms = (await all('form_submissions')).map((f) => {
    const _id = new ObjectId();
    formIds.set(String(f._id), _id);
    const a = f.attachment, p = f.payment;
    return {
      _id, formType: f.type, subject: f.subject ?? null, pageUrl: f.page ?? null, name: f.name ?? null, email: f.email ?? null, phone: f.phone ?? null,
      answers: f.fields || {}, ...(a ? { attachmentFileId: a.id, attachmentName: a.name, attachmentSize: a.size, attachmentType: a.type } : {}),
      status: f.status || 'new', staffNote: f.note ?? null,
      ...(p ? { paymentOrderNumber: p.order, paymentAmount: p.amount, paymentStatus: p.status, paymentTrackingId: p.tracking_id ?? null, paymentMode: p.mode ?? null } : {}),
      userId: uid(f.user_id), createdAt: f.created_at || null, updatedAt: f.updated_at || null, updatedBy: uid(f.updated_by),
    };
  });
  await put('websiteFormSubmissions', forms);

  await put('ccavenuePayments', (await all('payments')).map((o) => {
    const registration = o.registration ? { ...o.registration } : null;
    if (registration && registration.submission && formIds.has(String(registration.submission))) registration.submission = String(formIds.get(String(registration.submission)));
    return {
      orderNumber: o._id, purpose: o.kind || 'course', userId: uid(o.user_id), email: o.email ?? null, courseNumber: o.course ?? null,
      courseTitle: o.course_title ?? null, amount: o.amount, listPrice: o.list_price ?? null, couponCode: o.coupon ?? null, status: o.status,
      trackingId: o.tracking_id ?? null, bankReference: o.bank_ref ?? null, paymentMode: o.mode ?? null, gatewayMessage: o.message ?? null,
      billing: o.bill || null, registration, createdAt: o.created_at || null, completedAt: o.decided_at || null,
    };
  }));

  await put('registrationsAndStudents', (await all('hub_records')).map((h) => ({
    recordId: String(h._id), recordType: h.kind, status: h.status, email: h.email ?? null, details: h.data || {},
    isDeleted: !!h.deleted, createdAt: h.created_at || null, updatedAt: h.updated_at || null,
  })));

  const doubtCounter = old.has('counters') ? await src.collection('counters').findOne({ _id: 'doubts' }) : null;
  const maxQ = (await dst.collection('learnerQuestions').find({ questionNumber: { $lt: 990000 } }).sort({ questionNumber: -1 }).limit(1).toArray())[0];
  const value = Math.max((doubtCounter && doubtCounter.n) || 0, (maxQ && maxQ.questionNumber) || 0);
  await put('numberCounters', value ? [{ name: 'questionNumber', value }] : []);

  // uploaded files (GridFS): same file ids, new bucket names; paths that start with a user or form id get the new id
  const BUCKETS = { files_resumes: 'resumeFiles', files_course_media: 'courseMediaFiles', files_receipts: 'paymentReceiptFiles', files_form_files: 'formAttachmentFiles' };
  for (const [from, to] of Object.entries(BUCKETS)) {
    const files = await all(from + '.files');
    const moved = files.map((f) => {
      let filename = f.filename;
      if (to === 'resumeFiles') filename = swapUser(filename);
      if (to === 'formAttachmentFiles') { const [first, ...rest] = filename.split('/'); const n = formIds.get(first); if (n) filename = [String(n), ...rest].join('/'); }
      const metadata = { ...(f.metadata || {}) };
      if (metadata.owner) metadata.owner = String(uid(metadata.owner) || metadata.owner);
      if (metadata.form && formIds.has(String(metadata.form))) { metadata.formId = String(formIds.get(String(metadata.form))); delete metadata.form; }
      return { ...f, filename, metadata };
    });
    await put(to + '.files', moved);
    const chunks = old.has(from + '.chunks') ? src.collection(from + '.chunks').find({}) : null;
    let n = 0, batch = [];
    if (chunks) for await (const c of chunks) { batch.push(c); n++; if (batch.length >= 50) { await dst.collection(to + '.chunks').insertMany(batch); batch = []; } }
    if (batch.length) await dst.collection(to + '.chunks').insertMany(batch);
    count[to + '.chunks'] = n;
  }

  console.log(`Copied "${FROM}" → "${TO}" (the old database was not changed):`);
  for (const [k, v] of Object.entries(count)) console.log('  ' + k.padEnd(24) + v);
  console.log('Skipped on purpose: refresh_tokens, email_tokens, rate (sign-in sessions, email links, rate limits).');
} catch (e) {
  console.error('Copy stopped: ' + e.message);
  process.exitCode = 1;
} finally {
  await conn.close();
}
