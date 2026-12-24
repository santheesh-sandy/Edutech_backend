// The one-time changes for a database from before 12 December 2026 (part of npm run setup):  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { ALL_MODELS } from '../src/models/index.js';
import { renameCollections, NEW_NAMES } from '../scripts/rename-collections.js';
import { renameFields } from '../scripts/rename-fields.js';
import { splitRecords } from '../scripts/split-records.js';
import { tidyDb } from '../scripts/tidy-db.js';

let mongo, client, db;
before(async () => { mongo = await MongoMemoryServer.create(); ({ client, db } = await connect(mongo.getUri(), 'ingage_rename')); });
after(async () => { client && (await client.close()); mongo && (await mongo.stop()); });

test('old collections get the new names with their documents; a second run changes nothing', async () => {
  await db.collection('onlinePayments').insertOne({ orderNumber: 'A1', created_at: new Date(0), billing: { zip: '600001', co: 'X' } });
  await db.collection('careerHubRecords').insertOne({ recordId: 'r1', recordType: 'registration' });
  await db.collection('receiptFiles.files').insertOne({ filename: 'registration/a.pdf' });
  assert.equal((await renameCollections(db)).length, 3);
  assert.equal((await db.collection('registrationsAndStudents').findOne()).recordId, 'r1');
  assert.equal((await db.collection('paymentReceiptFiles.files').findOne()).filename, 'registration/a.pdf');
  assert.equal((await renameFields()).ccavenuePayments, 1);
  const o = await db.collection('ccavenuePayments').findOne();
  assert.deepEqual([o.createdAt, o.billing], [new Date(0), { pinCode: '600001', companyName: 'X' }]);
  assert.deepEqual(await renameCollections(db), []);
  assert.ok(Object.values(await renameFields()).every((n) => n === 0));
  const now = (await db.listCollections().toArray()).map((c) => c.name);
  assert.ok(!now.some((n) => Object.hasOwn(NEW_NAMES, n)), 'no old name is left');
  assert.ok(!ALL_MODELS.some((m) => Object.hasOwn(NEW_NAMES, m.collection.collectionName)), 'the app uses the new names');
});

test('two filled collections are never mixed or removed', async () => {
  await db.collection('onlinePayments').insertOne({ orderNumber: 'B1' });
  await assert.rejects(renameCollections(db), /Both "onlinePayments" and "ccavenuePayments"/);
  assert.equal(await db.collection('onlinePayments').countDocuments(), 1);
  assert.equal(await db.collection('ccavenuePayments').countDocuments(), 1);
});

test('extraDetails leaves the accounts; sign-up answers only fill what the learner profile does not have', async () => {
  const [a, b, c] = await Promise.all([{ pf: { situation: 'college', goal: 'Job' } }, {}, undefined].map(async (extraDetails, n) => (await db.collection('users').insertOne({ email: `u${n}@x.test`, ...(extraDetails ? { extraDetails } : {}) })).insertedId));
  await db.collection('learnerProfiles').insertOne({ userId: a, email: 'u0@x.test', careerGoal: 'Newer goal', city: 'Salem' });
  assert.equal((await renameFields()).accounts, 2);
  assert.equal(await db.collection('users').countDocuments({ extraDetails: { $exists: true } }), 0);
  const p = await db.collection('learnerProfiles').findOne({ userId: a });
  assert.deepEqual([p.currentSituation, p.careerGoal, p.city], ['college', 'Newer goal', 'Salem']);
  assert.equal(await db.collection('learnerProfiles').countDocuments({ userId: { $in: [b, c] } }), 0);
  assert.equal((await renameFields()).accounts, 0);
});

test('module quiz keys get full names (old short lmsData names too); a second run changes nothing', async () => {
  await db.collection('learnerProgress').deleteMany({});
  await db.collection('learnerProgress').insertMany([
    { userId: 'a', lmsData: { lessonQuizResults: { m1q: { score: 4, answers: [1] }, c6_m2q: { score: 3, answers: [] } }, lessonQuizAttempts: { m5q: 3, c13_m1q: 1 }, jobApplications: [0] } },
    { userId: 'b', lmsData: { lq: { m10q: { s: 5, a: [2] } }, lqt: { m10q: 2 } } },
  ]);
  assert.equal((await renameFields()).learnerProgress, 2);
  const [a, b] = await db.collection('learnerProgress').find().sort({ userId: 1 }).toArray();
  assert.deepEqual(a.lmsData, { lessonQuizResults: { course1_module1_quiz: { score: 4, answers: [1] }, course6_module2_quiz: { score: 3, answers: [] } },
    lessonQuizAttempts: { course1_module5_quiz: 3, course13_module1_quiz: 1 }, jobApplications: [0] });
  assert.deepEqual(b.lmsData, { lessonQuizResults: { course1_module10_quiz: { score: 5, answers: [2] } }, lessonQuizAttempts: { course1_module10_quiz: 2 } });
  assert.equal((await renameFields()).learnerProgress, 0);
});

test('registrationsAndStudents is split into its own collections; a dry run and a second run change nothing', async () => {
  const at = new Date('2026-11-01'), put = (recordType, status, details, more) => ({ recordId: recordType + Math.random(), recordType, status, isDeleted: false, email: details.email, details, createdAt: at, ...more });
  const old = db.collection('registrationsAndStudents');
  await old.deleteMany({});
  await db.collection('users').insertOne({ email: 'has@x.test' });
  await db.collection('collegeRegistrations').insertOne({ registrationNumber: 'CR-2026-00001', collegeName: 'PSG', collegeEmail: 'p@psg.test', contactPersonName: 'K', status: 'new', createdAt: at });
  await old.insertMany([
    put('student', 'active', { code: 'ING-000004', name: 'Asha', email: 'Asha@x.test', course: 'AI', courses: ['AI', 'IoT'], feesByCourse: { AI: 499 }, batch: 'B1' }),
    put('registration', 'verified', { name: 'Asha', email: 'asha@x.test', course: 'Cloud', amount: 999, college: 'ABC' }),
    put('registration', 'pending', { name: 'Unpaid', email: 'unpaid@x.test', course: 'AI' }),
    put('user', 'active', { name: 'Asha', email: 'asha@x.test', role: 'student' }),
    put('user', 'active', { name: 'Solo', email: 'solo@x.test', role: 'student' }),
    put('user', 'active', { name: 'Has', email: 'has@x.test', role: 'student' }),
    put('user', 'active', { name: 'Boss', email: 'boss@x.test', role: 'admin' }),
    put('student', 'active', { name: 'Binned', email: 'bin@x.test' }, { isDeleted: true }),
    put('batch', 'running', { batch: 'B1', course: 'AI', capacity: 40, startsOn: '2026-12-01' }),
    put('college', 'scheduled', { college: 'PSG', email: 'p@psg.test', registrationNumber: 'CR-2026-00001', webinar: '2026-12-20' }),
    put('college', 'pending', { college: 'Own College', rep: 'Dr. R', email: 'O@own.test', year: 'Final' }),
  ]);
  const before = await old.find().sort({ _id: 1 }).toArray();
  const plan = await splitRecords(db);
  assert.deepEqual([plan.students, plan.batches, plan.colleges, plan.skipped], [2, 1, 2, 1]);
  assert.equal(await db.collection('studentRecords').countDocuments(), 0, 'a dry run writes nothing');
  assert.equal((await splitRecords(db, { apply: true })).changed, 5);
  assert.equal((await splitRecords(db, { apply: true })).changed, 0, 'safe to run again');
  assert.deepEqual(await old.find().sort({ _id: 1 }).toArray(), before, 'the old collection is not touched');

  const [asha, solo] = await db.collection('studentRecords').find().sort({ studentCode: 1 }).toArray();
  assert.deepEqual([asha.studentCode, asha.email, asha.college, asha.batchName, asha.courses, asha.coursePayments], ['ING-000004', 'asha@x.test', 'ABC', 'B1', ['AI', 'IoT', 'Cloud'], [{ courseTitle: 'AI', amount: 499 }, { courseTitle: 'Cloud', amount: 999 }]]);
  assert.deepEqual([solo.studentCode, solo.email], ['ING-000005', 'solo@x.test']);
  const batch = await db.collection('courseBatches').findOne();
  assert.deepEqual([batch.batchCode, batch.batchName, batch.capacity, batch.status], ['BAT-00001', 'B1', 40, 'running']);
  const [psg, own] = await db.collection('collegeRegistrations').find().sort({ registrationNumber: 1 }).toArray();
  assert.deepEqual([psg.status, psg.webinarDate], ['scheduled', '2026-12-20']);
  assert.deepEqual([own.collegeName, own.collegeEmail, own.status, own.studyYear], ['Own College', 'o@own.test', 'new', 'Final']);
});

test('tidy:db: a dry run changes nothing; --apply gives full names, removes leftovers of deleted accounts, keeps payments', async () => {
  const c = (n) => db.collection(n), at = new Date();
  for (const n of ['users', 'courses', 'courseModules', 'learnerProfiles', 'learnerQuizResults', 'ccavenuePayments', 'paymentErrors', 'skillAssessments', 'learnerProgress']) await c(n).deleteMany({});
  const live = (await c('users').insertOne({ email: 'live@x.test' })).insertedId, gone = (await c('users').insertOne({ email: 'gone@x.test' })).insertedId;
  await c('users').deleteOne({ _id: gone });
  const course = (await c('courses').insertOne({ courseNumber: 6, title: 'Cyber', iv: 'v.mp4', biz: 'old text', businessUse: 'new text' })).insertedId;
  await c('courseModules').insertOne({ courseId: course, courseNumber: 6, moduleNumber: 1, exercise: 'About', pmk: 70, shq: 1 });
  await c('learnerProfiles').insertMany([{ userId: live, email: 'live@x.test' }, { userId: gone, email: 'gone@x.test' }]);
  await c('learnerQuizResults').insertOne({ userId: gone, quizKey: 'course6_module1_quiz' });
  // module progress of a course the learner left: its enrolment is gone
  await c('learnerModuleProgress').deleteMany({}); await c('learnerModuleProgress').insertOne({ userId: live, enrollmentId: gone, moduleId: gone, courseNumber: 6, moduleNumber: 1 });
  await c('ccavenuePayments').insertOne({ orderNumber: 'P1', userId: gone, email: 'gone@x.test', createdAt: at });
  await c('paymentErrors').insertOne({ userId: gone, email: 'gone@x.test', createdAt: at, gateway: { orderStatus: 'Aborted' }, details: { code: 'card_off', activeOptions: ['OPTUPI'] } });
  // a package course saved with ₹0, its nested billing, and a Google account
  await c('users').updateOne({ _id: live }, { $set: { linkedAccounts: [{ provider: 'google', providerUserId: 'g1', linkedAt: at }] } });
  await c('learnerSubscriptions').deleteMany({}); await c('learnerEnrollments').deleteMany({});
  await c('ccavenuePayments').insertOne({ orderNumber: 'P2', userId: live, email: 'live@x.test', status: 'paid', createdAt: at, billing: { name: 'Live L', city: 'Madurai', state: 'Tamil Nadu', pinCode: '625008' }, registration: { course: 'X' } });
  await c('learnerSubscriptions').insertOne({ userId: live, packageCode: 'silver', packageName: 'Silver', price: 4999, amountPaid: 2499, couponCode: 'MIRP', orderNumber: 'P2', coursesUnlocked: [6], status: 'active' });
  await c('learnerEnrollments').insertOne({ userId: live, courseNumber: 6, courseTitle: 'Cyber', packageCode: 'silver', orderNumber: 'P2', invoiceNumber: 'I1', amountPaid: 0, listPrice: 4999, couponCode: '', billing: {}, completedLessons: [] });
  await c('upiQrPayments').deleteMany({}); await c('upiQrPayments').insertOne({ a: 1 }); await c('upiQrPayments').deleteMany({});
  await c('skillAssessments').dropIndexes(); await c('skillAssessments').createIndex({ userId: 1 });
  const snap = async () => JSON.stringify([await c('courses').find().toArray(), await c('courseModules').find().toArray(), await c('learnerProfiles').countDocuments(), await c('skillAssessments').indexes()]);
  const was = await snap(), plan = await tidyDb(db, { remove: true });
  assert.ok(plan.removed >= 3 && plan.links === 0 && plan.renamed === 5 && plan.indexes > 0 && plan.dropped === 1, JSON.stringify(plan));
  assert.equal(await snap(), was, 'a dry run writes nothing');
  const counts = async () => Object.fromEntries(await Promise.all(ALL_MODELS.map(async (M) => [M.collection.collectionName, await M.collection.countDocuments()])));
  const before_ = await counts();
  await tidyDb(db, { apply: true });
  for (const [name, n] of Object.entries(await counts())) assert.ok(n >= before_[name], name + ': no record is deleted unless asked for');
  assert.equal((await tidyDb(db, { apply: true })).changed, 0);
  await tidyDb(db, { apply: true, remove: true });
  const k = await c('courses').findOne({ courseNumber: 6 }), m = await c('courseModules').findOne({ courseNumber: 6 });
  assert.deepEqual([k.introVideoUrl, k.businessUse, 'iv' in k, 'biz' in k], ['v.mp4', 'new text', false, false]);
  assert.deepEqual([m.explanation, m.passMarkPercent, m.shuffleQuestions, 'pmk' in m], ['About', 70, 1, false]);
  assert.deepEqual((await c('learnerProfiles').find().toArray()).map((p) => p.email), ['live@x.test']);
  assert.equal(await c('learnerQuizResults').countDocuments(), 0);
  assert.equal(await c('learnerModuleProgress').countDocuments({ enrollmentId: gone }), 0);
  assert.deepEqual([await c('ccavenuePayments').countDocuments(), await c('paymentErrors').countDocuments()], [2, 1], 'payments always stay');
  const e = await c('learnerEnrollments').findOne(), o = await c('ccavenuePayments').findOne({ orderNumber: 'P2' }), er = await c('paymentErrors').findOne(), u = await c('users').findOne({ _id: live }), pr = await c('learnerProfiles').findOne({ userId: live });
  assert.deepEqual([e.amountPaid, e.listPrice, e.couponCode, e.invoiceNumber, e.billingName, e.billingCity, 'billing' in e], [2499, 4999, 'MIRP', 'I1', 'Live L', 'Madurai', false]);
  assert.deepEqual([o.billingPinCode, o.registrationCourse, 'billing' in o, 'registration' in o], ['625008', 'X', false, false]);
  assert.deepEqual([er.gatewayOrderStatus, er.detailCode, er.detailActiveOptions, 'gateway' in er, 'details' in er], ['Aborted', 'card_off', ['OPTUPI'], false, false]);
  assert.deepEqual([u.linkedAccounts, u.googleAccountId], [['google'], 'g1']);
  assert.deepEqual([pr.fullName, pr.city, pr.pinCode], ['Live L', 'Madurai', '625008'], 'the profile gets the address of the payment');
  assert.ok((await c('skillAssessments').indexes()).some((i) => i.key.userId && i.unique));
  assert.equal((await tidyDb(db, { apply: true, remove: true })).changed, 0, 'safe to run again');
});
