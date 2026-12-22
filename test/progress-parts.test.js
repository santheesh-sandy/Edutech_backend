// Learner progress: quiz results, resume, job applications and certificates in their own collections:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { LearnerProgress } from '../src/models/index.js';
import { splitProgress, joinProgress, moveProgressParts } from '../src/models/learner-progress-parts.js';

const ORIGIN = 'http://localhost:5173';
let mongo, client, db, server, base;
before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'ingage_parts'));
  const config = readConfig({ JWT_SECRET: 'x'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0' });
  const { app } = createApp({ config, mailer: createMailer(config, () => {}), log: () => {} });
  server = app.listen(0); await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port; config.publicUrl = base;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'POST', body, token } = {}) {
  const h = { Origin: ORIGIN, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const cookie = (r.headers.getSetCookie() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('ig_at='));
  return { status: r.status, body: await r.json().catch(() => null), token: cookie && decodeURIComponent(cookie.slice(6)) };
}
const learner = async (email) => {
  await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1', details: { fullName: 'L' } } });
  return (await call('/auth/v1/login', { body: { email, password: 'Passw0rd1' } })).token;
};
const plain = (x) => JSON.parse(JSON.stringify(x));

// the shape the live site saves
const LMS = {
  lessonQuizResults: { course1_module1_quiz: { score: 4, answers: [1, 0, 2, 1, 3] }, course6_module2_quiz: { score: 2, answers: [0, 0] } },
  lessonQuizAttempts: { course1_module1_quiz: 1, course1_module5_quiz: 3 },
  resume: { fullName: 'Santheesh S', email: 's@x.test', targetRole: 'Junior Network Engineer', skills: '' },
  jobApplications: [0, 4], applicationStatus: { 4: 'Shortlisted', 7: 'Rejected' },
  certificateDates: { 1: '2026-11-20T10:37:52.372Z' },
  interviewPreparation: { req: '2026-12-04T13:55:04.958Z' }, hasJoinedAlumni: 1,
};

test('split and join give back the same lmsData; unusual or empty fields stay in lmsData', () => {
  const { rest, parts } = splitProgress(LMS);
  assert.deepEqual(rest, { interviewPreparation: LMS.interviewPreparation, hasJoinedAlumni: 1 });
  assert.deepEqual(parts.quiz.map((q) => [q.quizKey, q.courseNumber, q.moduleNumber, q.isFinished, q.score, q.attempts]), [
    ['course1_module1_quiz', 1, 1, true, 4, 1], ['course6_module2_quiz', 6, 2, true, 2, undefined], ['course1_module5_quiz', 1, 5, false, undefined, 3]]);
  assert.deepEqual(parts.jobs, [{ jobIndex: 0, applicationNumber: 1, isApplied: true }, { jobIndex: 4, applicationNumber: 2, isApplied: true, status: 'Shortlisted' }, { jobIndex: 7, isApplied: false, status: 'Rejected' }]);
  assert.deepEqual(parts.certificates, [{ courseNumber: 1, issuedOn: '2026-11-20T10:37:52.372Z' }]);
  assert.deepEqual(joinProgress(rest, parts), LMS);
  const odd = { lessonQuizResults: {}, resume: 'text', jobApplications: { a: 1 }, certificateDates: [] };
  assert.deepEqual(splitProgress(odd).rest, odd);
  assert.equal(joinProgress(odd, { quiz: [], resume: [], jobs: [], certificates: [] }), odd);
});

test('the API saves the parts in their own collections and gives the whole lmsData back', async () => {
  const t = await learner('parts@x.test'), other = await learner('other@x.test');
  await call('/rest/v1/learning-progress', { method: 'PUT', token: other, body: { enrollments: [], lmsData: { resume: { fullName: 'Other' } } } });
  const s = await call('/rest/v1/learning-progress', { method: 'PUT', token: t, body: { enrollments: [{ courseNumber: 1, completedLessons: [] }], lmsData: LMS } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const me = await db.collection('users').findOne({ email: 'parts@x.test' });
  // the status of an application is set by Admin only: what the learner's browser sent is not kept
  assert.equal(await db.collection('learnerJobApplications').countDocuments({ userId: me._id, status: { $exists: true } }), 0);
  await db.collection('learnerJobApplications').updateOne({ userId: me._id, jobIndex: 4 }, { $set: { status: 'Shortlisted' } });
  await db.collection('learnerJobApplications').insertOne({ userId: me._id, jobIndex: 7, isApplied: false, status: 'Rejected' });
  const stored = await db.collection('learnerProgress').findOne({ userId: me._id });
  assert.deepEqual(stored.lmsData, { interviewPreparation: LMS.interviewPreparation, hasJoinedAlumni: 1 });
  assert.equal(await db.collection('learnerQuizResults').countDocuments({ userId: me._id }), 3);
  assert.equal((await db.collection('learnerResumes').findOne({ userId: me._id })).targetRole, 'Junior Network Engineer');
  assert.equal(await db.collection('learnerJobApplications').countDocuments({ userId: me._id }), 3);
  assert.equal((await db.collection('learnerCertificates').findOne({ userId: me._id })).courseNumber, 1);
  const r = await call('/rest/v1/learning-progress?mine=true', { method: 'GET', token: t });
  assert.deepEqual(plain(r.body.data[0].lmsData), plain(LMS));
  const dash = await call('/rest/v1/learner-dashboard', { method: 'GET', token: t });
  assert.deepEqual(plain(dash.body.data.progress.lmsData), plain(LMS));

  // a new save replaces the parts (a restarted quiz, a withdrawn application, a cleared resume)
  const next = { ...LMS, lessonQuizResults: { course6_module2_quiz: { score: 2, answers: [0, 0] } }, jobApplications: [4] };
  delete next.resume;
  await call('/rest/v1/learning-progress', { method: 'PUT', token: t, body: { lmsData: next } });
  assert.deepEqual(plain((await call('/rest/v1/learning-progress?mine=true', { method: 'GET', token: t })).body.data[0].lmsData), plain(next));
  assert.equal(await db.collection('learnerResumes').countDocuments({ userId: me._id }), 0);
  assert.equal(await db.collection('learnerResumes').countDocuments(), 1, "the other learner's resume stays");
});

test('setup moves lmsData saved before into the new collections once, keeping parts moved earlier', async () => {
  const userId = (await db.collection('users').insertOne({ email: 'old@x.test' })).insertedId;
  await db.collection('learnerResumes').insertOne({ userId, fullName: 'kept' });
  const { resume, ...noResume } = LMS;
  await db.collection('learnerProgress').insertOne({ userId, enrollments: [], lmsData: noResume });
  assert.equal(await moveProgressParts(LearnerProgress), 1);
  assert.deepEqual((await db.collection('learnerProgress').findOne({ userId })).lmsData, { interviewPreparation: LMS.interviewPreparation, hasJoinedAlumni: 1 });
  assert.equal((await db.collection('learnerResumes').findOne({ userId })).fullName, 'kept');
  assert.equal(await db.collection('learnerQuizResults').countDocuments({ userId }), 3);
  assert.equal(await moveProgressParts(LearnerProgress), 0);
});
