// The one-time changes for a database from before 12 December 2026 (part of npm run setup):  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { ALL_MODELS } from '../src/models/index.js';
import { renameCollections, NEW_NAMES } from '../scripts/rename-collections.js';
import { renameFields } from '../scripts/rename-fields.js';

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
