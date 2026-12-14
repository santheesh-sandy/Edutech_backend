// Admin uploads of course videos to Amazon S3 (course-media.service), with a stand-in for S3: nothing leaves this PC.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { ALL_MODELS } from '../src/models/index.js';
import { mergeCourse1 } from '../scripts/restore-course1.js';

const ORIGIN = 'http://localhost:5173';
let mongo, client, db, server, base, staff, learner;
const STORE = new Map(); // S3 stand-in: key → bytes
const signed = [];

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'ingage_media'));
  for (const m of ALL_MODELS) await m.createIndexes();
  const config = readConfig({ JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0' });
  const { app, services } = createApp({ config, mailer: createMailer(config, () => {}), log: () => {} });
  const s3 = services.s3;
  s3.configured = true;
  s3.uploadUrl = async (key, type) => { signed.push({ key, type }); return 'https://ingage-lms.s3.ap-south-1.amazonaws.com/' + encodeURIComponent(key) + '?X-Amz-Signature=test'; };
  s3.put = async (key, body, length) => { const parts = []; for await (const c of body) parts.push(c); const b = Buffer.concat(parts); assert.equal(b.length, length); STORE.set(key, b); };
  s3.head = async (key) => (STORE.has(key) ? { size: STORE.get(key).length } : null);
  server = app.listen(0); await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port; config.publicUrl = base;
  // course 7, whose other files are in the S3 folder "Mobile App Development"
  const courseId = (await db.collection('courses').insertOne({ courseNumber: 7, title: 'Mobile App Development', courseType: 'portal' })).insertedId;
  await db.collection('courseLessons').insertOne({ courseId, courseNumber: 7, lessonCode: 'm1s1', fileUrl: 'https://ingage-lms.s3.ap-south-1.amazonaws.com/Mobile+App+Development/Videos/intro.mp4' });
  for (const [email, isStaff] of [['boss@x.test', true], ['kid@x.test', false]]) {
    await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1', details: { fullName: 'A' } } });
    if (isStaff) await db.collection('staffMembers').insertOne({ userId: (await db.collection('users').findOne({ email }))._id, role: 'admin', createdAt: new Date() });
  }
  staff = (await call('/auth/v1/login', { body: { email: 'boss@x.test', password: 'Passw0rd1' } })).token;
  learner = (await call('/auth/v1/login', { body: { email: 'kid@x.test', password: 'Passw0rd1' } })).token;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'POST', body, token, raw, type } = {}) {
  const h = { Origin: ORIGIN, ...(token ? { Authorization: 'Bearer ' + token } : {}) };
  if (raw !== undefined) h['Content-Type'] = type || 'application/octet-stream'; else if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, { method, headers: h, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body) });
  const cookie = (r.headers.getSetCookie() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('ig_at='));
  return { status: r.status, body: await r.json().catch(() => null), token: cookie && decodeURIComponent(cookie.slice(6)) };
}

test('Admin video upload goes to S3 under the course folder and module, with a record in MongoDB', async () => {
  const file = Buffer.from('fake mp4 bytes '.repeat(1000));
  const req = { courseNumber: 7, courseTitle: 'Mobile App Development', moduleNumber: 3, lessonNumber: 2, part: 'lesson', fileName: 'Flutter Widgets #1.mp4', size: file.length };
  assert.equal((await call('/api/admin/media', { body: req })).status, 401);
  assert.equal((await call('/api/admin/media', { body: req, token: learner })).status, 403);
  assert.equal((await call('/api/admin/media', { body: { ...req, fileName: 'virus.exe' }, token: staff })).status, 400);
  assert.equal((await call('/api/admin/media', { body: { ...req, part: 'module-video', fileName: 'notes.pdf' }, token: staff })).status, 400);
  assert.equal((await call('/api/admin/media', { body: { ...req, size: 6 * 1024 ** 3 }, token: staff })).status, 413);

  const s = await call('/api/admin/media', { body: req, token: staff });
  assert.equal(s.status, 201);
  assert.match(s.body.s3Key, /^Mobile App Development\/Module 03\/videos\/\d{8}-\d{6}-Flutter-Widgets-1\.mp4$/);
  assert.equal(s.body.fileUrl, 'https://ingage-lms.s3.ap-south-1.amazonaws.com/' + s.body.s3Key.split('/').map((p) => encodeURIComponent(p).replace(/%20/g, '+')).join('/'));
  assert.match(s.body.uploadUrl, /X-Amz-Signature/);
  assert.equal(signed.at(-1).type, 'video/mp4');

  // not in S3 yet: finishing fails and the record says so
  assert.equal((await call(`/api/admin/media/${s.body.id}/finish`, { token: staff })).status, 409);
  // the file through the server (when the browser cannot reach S3 itself), then it is checked and marked uploaded
  assert.equal((await call(`/api/admin/media/${s.body.id}/file`, { method: 'PUT', raw: file.subarray(0, 10), token: staff })).status, 400); // wrong size
  const put = await call(`/api/admin/media/${s.body.id}/file`, { method: 'PUT', raw: file, type: 'video/mp4', token: staff });
  assert.equal(put.status, 200);
  assert.equal(put.body.status, 'uploaded');
  assert.equal(STORE.get(s.body.s3Key).length, file.length);
  const rec = await db.collection('courseFileUploads').findOne({ s3Key: s.body.s3Key });
  assert.equal(rec.status, 'uploaded'); assert.equal(rec.via, 'server'); assert.equal(rec.courseNumber, 7); assert.equal(rec.moduleNumber, 3); assert.equal(rec.lessonNumber, 2);
  assert.equal(rec.kind, 'video'); assert.equal(rec.uploadedByEmail, 'boss@x.test'); assert.ok(rec.uploadedAt);

  // a module explanation video and a course material go to their own folders; a new course uses its title
  const ev = await call('/api/admin/media', { body: { ...req, part: 'module-video', lessonNumber: undefined }, token: staff });
  assert.match(ev.body.s3Key, /^Mobile App Development\/Module 03\/videos\/\d{8}-\d{6}-explanation-Flutter-Widgets-1\.mp4$/);
  const mat = await call('/api/admin/media', { body: { courseNumber: 7, part: 'material', fileName: 'Lab manual.pdf', size: 100 }, token: staff });
  assert.match(mat.body.s3Key, /^Mobile App Development\/materials\/\d{8}-\d{6}-Lab-manual\.pdf$/);
  const fresh = await call('/api/admin/media', { body: { courseNumber: 99, courseTitle: 'Cloud / DevOps', moduleNumber: 1, part: 'lesson', fileName: 'a.mp4', size: 5 }, token: staff });
  assert.match(fresh.body.s3Key, /^Cloud DevOps\/Module 01\/videos\//);

  const list = await call('/api/admin/media?courseNumber=7', { method: 'GET', token: staff });
  assert.equal(list.status, 200); assert.equal(list.body.data.length, 3);
});

test('course 1: the 9 modules come back, lessons the admin added stay, other modules stay at the end', () => {
  const builtIn = Array.from({ length: 10 }, (_, i) => ({ moduleCode: 'm' + (i + 1), title: 'Built ' + (i + 1), lessons: [{ lessonCode: 'm' + (i + 1) + 'p1', fileUrl: 'x' + i }], quiz: [{ question: 'q' }] }));
  const now = [{ moduleCode: 'm1', title: 'Admin title', ev: 'video.mp4', lessons: [{ lessonCode: 'm1s1', fileUrl: 'v8' }, { lessonCode: 'm1p1', fileUrl: 'x0' }], quiz: [] }, { moduleCode: 'm12', title: 'Extra', lessons: [], quiz: [] }];
  const out = mergeCourse1(now, builtIn, 9);
  assert.equal(out.length, 10);
  assert.deepEqual(out[0].lessons.map((l) => l.lessonCode), ['m1p1', 'm1s1']);
  assert.equal(out[0].ev, 'video.mp4');
  assert.equal(out[0].quiz.length, 1);
  assert.equal(out[8].moduleCode, 'm9'); assert.equal(out[9].moduleCode, 'm12');
  assert.deepEqual(mergeCourse1(out, builtIn, 9).map((m) => m.lessons.length), out.map((m) => m.lessons.length)); // running it again changes nothing
});
