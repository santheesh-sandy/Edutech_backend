// Enrolments, module progress, MCQ results and certificates in their own collections, linked by enrollmentId:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { ALL_MODELS } from '../src/models/index.js';
import { moveEnrollments, relinkAll, addEnrollment } from '../src/models/learner-enrollments.js';

const ORIGIN = 'http://localhost:5173';
let mongo, client, db, server, base, token, me;

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'ingage_enrollments'));
  for (const m of ALL_MODELS) await m.createIndexes();
  const config = readConfig({ JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0' });
  const { app } = createApp({ config, mailer: createMailer(config, () => {}), log: () => {} });
  server = app.listen(0); await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port; config.publicUrl = base;

  // a course with 2 modules: module 1 has 2 lessons and a 2-question test, module 2 has 1 lesson and no test
  const courseId = (await db.collection('courses').insertOne({ courseNumber: 50, title: 'Test Course', courseType: 'portal' })).insertedId;
  await db.collection('courseModules').insertMany([
    { courseId, courseNumber: 50, moduleNumber: 1, moduleCode: 'm1', title: 'Basics', lessonCount: 2, quizQuestionCount: 2 },
    { courseId, courseNumber: 50, moduleNumber: 2, moduleCode: 'm2', title: 'Next', lessonCount: 1, quizQuestionCount: 0 },
  ]);
  const [m1, m2] = await db.collection('courseModules').find({ courseNumber: 50 }).sort({ moduleNumber: 1 }).toArray();
  await db.collection('courseLessons').insertMany([
    { courseId, courseNumber: 50, moduleId: m1._id, lessonNumber: 1, lessonCode: 'm1s1', title: 'One' },
    { courseId, courseNumber: 50, moduleId: m1._id, lessonNumber: 2, lessonCode: 'm1v1', title: 'Two' },
    { courseId, courseNumber: 50, moduleId: m2._id, lessonNumber: 1, lessonCode: 'm2s1', title: 'Three' },
  ]);
  await db.collection('courseQuizQuestions').insertMany([
    { courseId, courseNumber: 50, moduleId: m1._id, questionNumber: 1, question: 'What is 2 + 2?', options: ['3', '4'], correctOption: 1 },
    { courseId, courseNumber: 50, moduleId: m1._id, questionNumber: 2, question: 'Capital of India?', options: ['Delhi', 'Chennai'], correctOption: 0 },
  ]);
  await call('/auth/v1/signup', { body: { email: 'enr@x.test', password: 'Passw0rd1', details: { fullName: 'E' } } });
  token = (await call('/auth/v1/login', { body: { email: 'enr@x.test', password: 'Passw0rd1' } })).token;
  me = (await db.collection('users').findOne({ email: 'enr@x.test' }))._id;
  // proof of payment, so the server accepts the enrolment
  await db.collection('ccavenuePayments').insertOne({ orderNumber: 'INGENR1', purpose: 'course', userId: me, email: 'enr@x.test', courseNumber: 50, amount: 499, status: 'paid', createdAt: new Date() });
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'POST', body, token: t } = {}) {
  const h = { Origin: ORIGIN, ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const cookie = (r.headers.getSetCookie() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('ig_at='));
  return { status: r.status, body: await r.json().catch(() => null), token: cookie && decodeURIComponent(cookie.slice(6)) };
}
const save = (body) => call('/rest/v1/learning-progress', { method: 'PUT', token, body });
const read = async () => (await call('/rest/v1/learning-progress?mine=true', { method: 'GET', token })).body.data[0];
const plain = (x) => JSON.parse(JSON.stringify(x));

test('an enrolment is its own document; modules, MCQ answers and the certificate link to it', async () => {
  assert.equal((await save({ enrollments: [{ courseNumber: 50, enrolledOn: '01/12/2026', completedLessons: [] }],
    lmsData: { lessonQuizResults: { course50_module1_quiz: { score: 1, answers: [1, 1] } } } })).status, 200);
  const e = await db.collection('learnerEnrollments').findOne({ userId: me, courseNumber: 50 });
  assert.ok(e, 'one document per enrolment');
  assert.equal(e.courseTitle, 'Test Course'); assert.ok(e.courseId);
  assert.equal(e.status, 'active'); assert.equal(e.progressPercent, 0);
  assert.equal(e.startedAt.toISOString().slice(0, 10), '2026-12-01');
  assert.equal(e.amountPaid, 499, 'payment as the server knows it');
  assert.equal((await db.collection('learnerProgress').findOne({ userId: me })).enrollments, undefined, 'no copy left in learnerProgress');

  // module progress, one per module
  const mods = await db.collection('learnerModuleProgress').find({ enrollmentId: e._id }).sort({ moduleNumber: 1 }).toArray();
  assert.deepEqual(mods.map((m) => [m.moduleNumber, m.moduleTitle, m.lessonsDone, m.lessonsTotal, m.progressPercent]), [[1, 'Basics', 0, 2, 0], [2, 'Next', 0, 1, 0]]);
  assert.ok(mods.every((m) => m.userId.equals(me) && m.moduleId && m.createdAt && m.updatedAt));

  // the MCQ: enrolment, module and every question with the answer picked
  const q = await db.collection('learnerQuizResults').findOne({ userId: me, quizKey: 'course50_module1_quiz' });
  assert.ok(q.enrollmentId.equals(e._id)); assert.ok(q.moduleId.equals(mods[0].moduleId));
  assert.equal(q.score, 1); assert.equal(q.totalQuestions, 2);
  assert.deepEqual(q.questions.map((x) => [x.question, x.chosenAnswer, x.correctAnswer, x.isCorrect]), [['What is 2 + 2?', '4', '4', true], ['Capital of India?', 'Chennai', 'Delhi', false]]);

  // the website gets the same data back, without the fields the server added
  const row = await read();
  assert.deepEqual(Object.keys(row.enrollments[0]).sort(), ['amountPaid', 'completedLessons', 'courseNumber', 'enrolledOn', 'invoiceNumber', 'paymentMethod']);
  assert.deepEqual(plain(row.lmsData), { lessonQuizResults: { course50_module1_quiz: { score: 1, answers: [1, 1] } } });

  // lessons done and the module test passed: module 1 at 100 %, course at 50 %
  const created = e.createdAt;
  await new Promise((r) => setTimeout(r, 20));
  await save({ enrollments: [{ ...row.enrollments[0], completedLessons: ['c50_m1s1', 'c50_m1v1', 'c50_m1q'] }] }); // ids as the portal saves them for a course other than 1
  const e2 = await db.collection('learnerEnrollments').findOne({ _id: e._id });
  assert.equal(e2.progressPercent, 50); assert.equal(e2.createdAt.getTime(), created.getTime(), 'createdAt kept'); assert.ok(e2.updatedAt > created);
  const m2 = await db.collection('learnerModuleProgress').find({ enrollmentId: e._id }).sort({ moduleNumber: 1 }).toArray();
  assert.deepEqual(m2.map((m) => [m.lessonsDone, m.quizPassed, m.progressPercent]), [[2, true, 100], [0, false, 0]]);
  assert.equal(m2[0].createdAt.getTime(), mods[0].createdAt.getTime());

  // saving the same again changes no dates
  const before = (await db.collection('learnerQuizResults').findOne({ _id: q._id })).updatedAt;
  await save({ enrollments: (await read()).enrollments, lmsData: (await read()).lmsData });
  assert.equal((await db.collection('learnerQuizResults').findOne({ _id: q._id })).updatedAt.getTime(), before.getTime());
  assert.equal((await db.collection('learnerEnrollments').findOne({ _id: e._id })).updatedAt.getTime(), e2.updatedAt.getTime());

  // the certificate: started and completed dates, linked to the enrolment; the enrolment is completed
  await save({ lmsData: { ...(await read()).lmsData, certificateDates: { 50: '2026-12-10T09:00:00.000Z' } } });
  const c = await db.collection('learnerCertificates').findOne({ userId: me, courseNumber: 50 });
  assert.ok(c.enrollmentId.equals(e._id)); assert.ok(c.courseId.equals(e.courseId));
  assert.equal(c.startedAt.toISOString().slice(0, 10), '2026-12-01'); assert.equal(c.completedAt.toISOString(), '2026-12-10T09:00:00.000Z');
  const e3 = await db.collection('learnerEnrollments').findOne({ _id: e._id });
  assert.equal(e3.status, 'completed'); assert.equal(e3.progressPercent, 100); assert.equal(e3.completedAt.toISOString(), '2026-12-10T09:00:00.000Z');
});

test('setup moves enrolments saved in learnerProgress (read from there until then), once', async () => {
  const userId = (await db.collection('users').insertOne({ email: 'oldenr@x.test' })).insertedId;
  const old = { courseNumber: 50, invoiceNumber: 'ING/2026-27/1009', enrolledOn: '05/12/2026', amountPaid: 499, completedLessons: ['m1s1'] };
  await db.collection('learnerProgress').insertOne({ userId, enrollments: [old], lmsData: {} });
  const { enrollmentListOf } = await import('../src/models/learner-enrollments.js');
  assert.deepEqual(await enrollmentListOf(userId), [old], 'before the move the old list is still read');
  assert.equal(await moveEnrollments(), 1);
  const e = await db.collection('learnerEnrollments').findOne({ userId });
  assert.equal(e.invoiceNumber, 'ING/2026-27/1009'); assert.equal(e.progressPercent, 17, 'module 1: 1 of 3 items (2 lessons + test), module 2: 0');
  assert.equal((await db.collection('learnerProgress').findOne({ userId })).enrollments, undefined);
  assert.deepEqual(await enrollmentListOf(userId), [old]);
  assert.equal(await moveEnrollments(), 0, 'nothing left to move');
  assert.ok((await relinkAll()) >= 2);
});

test('course 1 tests written in the portal: kept in builtInQuizQuestions, results show each question', async () => {
  const { loadBuiltInQuizzes } = await import('../src/models/built-in-quiz-question.model.js');
  assert.equal(await loadBuiltInQuizzes(), 50, '10 modules × 5 questions');
  assert.equal(await loadBuiltInQuizzes(), 0, 'unchanged: nothing written again');
  const qs = await db.collection('builtInQuizQuestions').find({ quizKey: 'course1_module2_quiz' }).sort({ questionNumber: 1 }).toArray();
  const answers = qs.map((q, i) => (i === 4 ? (q.correctOption + 1) % q.options.length : q.correctOption));
  const lms = (await read()).lmsData;
  await save({ lmsData: { ...lms, lessonQuizResults: { ...lms.lessonQuizResults, course1_module2_quiz: { score: 4, answers } } } });
  const r = await db.collection('learnerQuizResults').findOne({ userId: me, quizKey: 'course1_module2_quiz' });
  assert.equal(r.moduleTitle, qs[0].moduleTitle); assert.equal(r.totalQuestions, 5);
  assert.deepEqual(r.questions.map((x) => x.isCorrect), [true, true, true, true, false]);
  assert.equal(r.questions[0].question, qs[0].question); assert.equal(r.questions[4].correctAnswer, qs[4].options[qs[4].correctOption]);
});

test('a shuffled test: answers are matched to the right questions (order saved by the portal, or worked out)', async () => {
  await db.collection('courseModules').updateOne({ courseNumber: 50, moduleNumber: 1 }, { $set: { shq: 1, sho: 1 } });
  const lms = (await read()).lmsData;
  // shown: question 2 first with its options swapped, then question 1 → both picks are right
  const shownOrder = { questionOrder: [1, 0], optionOrder: [[1, 0], [0, 1]] };
  await save({ lmsData: { ...lms, lessonQuizResults: { ...lms.lessonQuizResults, course50_module1_quiz: { score: 2, answers: [1, 1], shownOrder } } } });
  let q = await db.collection('learnerQuizResults').findOne({ userId: me, quizKey: 'course50_module1_quiz' });
  assert.equal(q.isShuffled, true);
  assert.deepEqual(q.questions.map((x) => [x.chosenAnswer, x.isCorrect]), [['4', true], ['Delhi', true]]);
  assert.deepEqual(plain((await read()).lmsData.lessonQuizResults.course50_module1_quiz.shownOrder), shownOrder, 'the website gets the order back');

  // saved before the order was kept: worked out from the learner's email, as the portal shuffles
  const { quizOrder } = await import('../src/models/quiz-order.js');
  const set = await db.collection('courseQuizQuestions').find({ courseNumber: 50 }).sort({ questionNumber: 1 }).toArray();
  const o = quizOrder('enr@x.test', 'c50_m1q', set, { shq: 1, sho: 1 });
  const shownRight = o.questionOrder.map((qi, i) => o.optionOrder[i].indexOf(set[qi].correctOption));
  await save({ lmsData: { ...lms, lessonQuizResults: { ...lms.lessonQuizResults, course50_module1_quiz: { score: 2, answers: shownRight } } } });
  q = await db.collection('learnerQuizResults').findOne({ userId: me, quizKey: 'course50_module1_quiz' });
  assert.deepEqual(q.questions.map((x) => x.isCorrect), [true, true]);
  await db.collection('courseModules').updateOne({ courseNumber: 50, moduleNumber: 1 }, { $unset: { shq: '', sho: '' } });
});

test('Admin reports: payment errors and a learner\'s details, for staff only', async () => {
  await call('/auth/v1/signup', { body: { email: 'boss@x.test', password: 'Passw0rd1', details: { fullName: 'Boss' } } });
  const staff = (await call('/auth/v1/login', { body: { email: 'boss@x.test', password: 'Passw0rd1' } })).token;
  await db.collection('staffMembers').insertOne({ userId: (await db.collection('users').findOne({ email: 'boss@x.test' }))._id, role: 'admin', createdAt: new Date() });
  await db.collection('paymentErrors').insertMany([
    { source: 'server', stage: 'after-payment', message: 'Enrolment could not be saved', orderNumber: 'ING1', courseNumber: 50, amount: 499, email: 'enr@x.test', createdAt: new Date() },
    { source: 'browser', stage: 'checkout', message: 'Network error', createdAt: new Date(Date.now() - 40 * 864e5) },
  ]);
  for (const path of ['/api/admin/payment-errors', '/api/admin/new-forms?since=2026-01-01', '/api/admin/learner-detail?email=enr@x.test']) {
    assert.equal((await call(path, { method: 'GET' })).status, 401);
    assert.equal((await call(path, { method: 'GET', token })).status, 403, 'a learner cannot read it');
  }
  const at = new Date(), forms = (since) => call('/api/admin/new-forms?since=' + since, { method: 'GET', token: staff });
  await db.collection('collegeRegistrations').insertOne({ registrationNumber: 'CR-NF-1', collegeName: 'New College', createdAt: at });
  assert.deepEqual((await forms(new Date(+at - 1).toISOString())).body.data.map((x) => [x.kind, x.text]), [['college', 'New College']]);
  assert.deepEqual((await forms(at.toISOString())).body.data, []);
  assert.equal((await forms('x')).status, 400);
  const pe = await call('/api/admin/payment-errors?days=30', { method: 'GET', token: staff });
  assert.equal(pe.status, 200);
  assert.deepEqual(pe.body.data.map((r) => r.stage), ['after-payment'], 'only the last 30 days');
  assert.equal((await call('/api/admin/payment-errors?days=90&source=browser', { method: 'GET', token: staff })).body.data.length, 1);

  // the details given on the forms and in the skill assessment show in Admin too (college, phone, education, package)
  const enr = await db.collection('users').findOne({ email: 'enr@x.test' });
  await db.collection('skillAssessments').insertOne({ userId: enr._id, email: 'enr@x.test', fullName: 'Enr', phone: '9876500000', institution: 'PSG College', qualification: 'B.E.', passingYear: 2026, city: 'Coimbatore', createdAt: new Date() });
  await db.collection('ccavenuePayments').insertOne({ orderNumber: 'INGENR2', purpose: 'registration', email: 'enr@x.test', courseTitle: 'IoT', amount: 499, status: 'paid', trackingId: 'T1', accessOpenedAt: new Date(), registration: { name: 'Enr', college: 'PSG College of Tech', course: 'IoT' }, createdAt: new Date() });
  await db.collection('learnerSubscriptions').insertOne({ userId: enr._id, email: 'enr@x.test', packageName: 'Silver', packageCode: 'silver', status: 'active', amountPaid: 4999, createdAt: new Date() });
  const d = (await call('/api/admin/learner-detail?email=ENR@x.test', { method: 'GET', token: staff })).body;
  assert.deepEqual([d.profile.college, d.profile.phone, d.profile.qualification, d.profile.passingYear, d.profile.city], ['PSG College', '9876500000', 'B.E.', '2026', 'Coimbatore']);
  assert.deepEqual([d.forms[0].isOpened, d.forms[0].details.college, d.forms[0].details.transactionId], [true, 'PSG College of Tech', 'T1']);
  assert.deepEqual([d.packages[0].packageName, d.packages[0].amountPaid], ['Silver', 4999]);
  assert.equal(d.learner.email, 'enr@x.test'); assert.equal(d.isLinked, true);
  assert.equal(d.enrollments[0].courseNumber, 50); assert.equal(d.enrollments[0].modules.length, 2);
  assert.ok(d.quizzes.some((q) => q.quizKey === 'course1_module2_quiz' && q.questions.length === 5 && q.questions[4].isCorrect === false));
  assert.equal(d.certificates[0].courseNumber, 50);
  assert.equal((await call('/api/admin/learner-detail?email=nobody@x.test', { method: 'GET', token: staff })).status, 404);
  // a student without an account yet: their record, and nobody else's courses
  await db.collection('studentRecords').insertOne({ studentCode: 'ING-000001', fullName: 'Later', email: 'later@x.test', college: 'ABC' });
  const late = (await call('/api/admin/learner-detail?email=later@x.test', { method: 'GET', token: staff })).body;
  assert.deepEqual([late.learner.userId, late.learner.studentCode, late.profile.college, late.enrollments, late.quizzes], [null, 'ING-000001', 'ABC', [], []]);

  // a course edited in Admin → Courses: its modules keep their ids, so the learner's links stay right
  const before = await db.collection('courseModules').find({ courseNumber: 50 }).sort({ moduleNumber: 1 }).toArray();
  const content = { title: 'Test Course', courseType: 'portal', curriculum: [
    { moduleCode: 'm1', title: 'Basics (new name)', lessons: [{ lessonCode: 'm1s1', title: 'One' }, { lessonCode: 'm1v1', title: 'Two' }], quiz: [{ question: 'What is 2 + 2?', options: ['3', '4'], correctOption: 1 }, { question: 'Capital of India?', options: ['Delhi', 'Chennai'], correctOption: 0 }] },
    { moduleCode: 'm2', title: 'Next', lessons: [{ lessonCode: 'm2s1', title: 'Three' }] }] };
  const put = await call('/rest/v1/course-catalog', { method: 'PUT', token: staff, body: [{ courseNumber: 50, content, isDeleted: false }] });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const after = await db.collection('courseModules').find({ courseNumber: 50 }).sort({ moduleNumber: 1 }).toArray();
  assert.deepEqual(after.map((m) => String(m._id)), before.map((m) => String(m._id)));
  await new Promise((r) => setTimeout(r, 300)); // the learners of the course are worked out again in the background
  const mp = await db.collection('learnerModuleProgress').findOne({ userId: me, moduleNumber: 1 });
  assert.ok(mp.moduleId.equals(before[0]._id)); assert.equal(mp.moduleTitle, 'Basics (new name)');
});

test('a free course (fee 0): the learner joins without paying; a course with a fee, hidden or coming soon is not opened that way', async () => {
  await db.collection('courses').insertMany([
    { courseNumber: 60, title: 'Free one', courseType: 'portal', fee: 0 }, { courseNumber: 61, title: 'Paid one', courseType: 'portal', fee: 499 },
    { courseNumber: 62, title: 'Free, soon', courseType: 'portal', fee: 0, comingSoon: 1 }, { courseNumber: 63, title: 'Free, hidden', courseType: 'portal', fee: 0, isHidden: true }, { courseNumber: 64, title: 'No fee set', courseType: 'portal' }]);
  await call('/auth/v1/signup', { body: { email: 'free@x.test', password: 'Passw0rd1', details: { fullName: 'F' } } });
  const t = (await call('/auth/v1/login', { body: { email: 'free@x.test', password: 'Passw0rd1' } })).token, uid = (await db.collection('users').findOne({ email: 'free@x.test' }))._id;
  const put = (body) => call('/rest/v1/learning-progress', { method: 'PUT', token: t, body });
  assert.equal((await put({ enrollments: [60, 61, 62, 63, 64].map((courseNumber) => ({ courseNumber, completedLessons: [], invoiceNumber: 'X', transactionId: 'X', amountPaid: 9 })) })).status, 200);
  const got = await db.collection('learnerEnrollments').find({ userId: uid }).toArray();
  assert.deepEqual(got.map((e) => [e.courseNumber, e.amountPaid, e.paymentMethod, e.invoiceNumber, e.transactionId]), [[60, 0, 'Free course', undefined, undefined]]);
  // the fee is put back later: whoever joined keeps the course
  await db.collection('courses').updateOne({ courseNumber: 60 }, { $set: { fee: 999 } });
  await put({ enrollments: [] });
  assert.equal(await db.collection('learnerEnrollments').countDocuments({ userId: uid, courseNumber: 60 }), 1);
});

test('Admin: application status and a reviewed task are saved in MongoDB, and an old browser of the learner cannot undo them', async () => {
  const staff = (await call('/auth/v1/login', { body: { email: 'boss@x.test', password: 'Passw0rd1' } })).token;
  const t = (await call('/auth/v1/login', { body: { email: 'free@x.test', password: 'Passw0rd1' } })).token;
  const put = (lmsData) => call('/rest/v1/learning-progress', { method: 'PUT', token: t, body: { lmsData } });
  const lms = async () => (await call('/rest/v1/learning-progress?mine=true', { method: 'GET', token: t })).body.data[0].lmsData;
  const set = (body, who = staff) => call('/api/admin/learner-status', { method: 'PATCH', token: who, body: { email: 'free@x.test', ...body } });
  const task = { name: 'lab.pkt', size: 10, note: 'v1', submittedOn: '22/12/2026', status: 'Submitted' };
  assert.equal((await put({ jobApplications: [0, 3], practicalTask: task })).status, 200);
  assert.equal((await set({ jobIndex: 3, status: 'Selected' }, t)).status, 403, 'staff only');
  assert.equal((await set({ jobIndex: 3, status: 'Hired!' })).status, 400);
  assert.equal((await set({ jobIndex: 9, status: 'Selected' })).status, 404);
  assert.equal((await set({ jobIndex: 3, status: 'Selected' })).status, 200);
  assert.equal((await set({ taskStatus: 'Reviewed' })).status, 200);
  assert.deepEqual([(await lms()).applicationStatus, (await lms()).practicalTask.status], [{ 3: 'Selected' }, 'Reviewed']);
  await put({ jobApplications: [0, 3], applicationStatus: { 0: 'Selected', 3: 'Applied' }, practicalTask: task });
  assert.deepEqual([(await lms()).applicationStatus, (await lms()).practicalTask.status], [{ 3: 'Selected' }, 'Reviewed']);
  await put({ jobApplications: [0, 3], practicalTask: { ...task, note: 'v2', status: 'Reviewed' } });
  assert.equal((await lms()).practicalTask.status, 'Submitted', 'new work is reviewed again');
  assert.equal((await call('/rest/v1/course-catalog', { method: 'PUT', token: staff, body: { courseNumber: 60, content: { title: 'Free one', fee: -5 } } })).status, 400, 'a wrong fee is refused');
});

test('a course given to a brand-new learner shows on their dashboard', async () => {
  await call('/auth/v1/signup', { body: { email: 'given@x.test', password: 'Passw0rd1', details: { fullName: 'G' } } });
  const t = (await call('/auth/v1/login', { body: { email: 'given@x.test', password: 'Passw0rd1' } })).token;
  const { _id } = await db.collection('users').findOne({ email: 'given@x.test' });
  await db.collection('learnerProgress').deleteMany({ userId: _id }); // nothing saved by the website yet
  await addEnrollment(_id, { courseNumber: 50, completedLessons: [], amountPaid: 0, paymentMethod: 'Free access (Admin)' });
  const r = await call('/rest/v1/learner-dashboard', { method: 'GET', token: t });
  assert.deepEqual(r.body.data.progress.enrollments.map((e) => e.courseNumber), [50]);
});
