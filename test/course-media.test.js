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
let mongo, client, db, server, base, staff, learner, svc;
const services = () => svc;
const STORE = new Map(); // S3 stand-in: key → bytes
const signed = [];

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'ingage_media'));
  for (const m of ALL_MODELS) await m.createIndexes();
  const config = readConfig({ JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0' });
  const { app, services } = createApp({ config, mailer: createMailer(config, () => {}), log: () => {} });
  svc = services;
  const s3 = services.s3;
  s3.configured = true;
  s3.uploadUrl = async (key, type) => { signed.push({ key, type }); return 'https://ingage-lms.s3.ap-south-1.amazonaws.com/' + encodeURIComponent(key) + '?X-Amz-Signature=test'; };
  s3.put = async (key, body, length) => { const parts = []; for await (const c of body) parts.push(c); const b = Buffer.concat(parts); assert.equal(b.length, length); STORE.set(key, b); };
  s3.head = async (key) => (STORE.has(key) ? { size: STORE.get(key).length } : null);
  // course-image/ files: STORE keys + a time, newest last
  s3.list = async (prefix) => [...STORE.keys()].filter((k) => k.startsWith(prefix)).map((k, i) => ({ key: k, etag: 'e' + STORE.get(k).length + 'x' + i, lastModified: i + 1 }));
  s3.openUrl = async (keyPath) => 'https://signed.test/' + keyPath;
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
  // a .zip is accepted as a course material only (not as a lesson)
  const zip = await call('/api/admin/media', { body: { courseNumber: 7, part: 'material', fileName: 'Lab files.zip', size: 100 }, token: staff });
  assert.equal(zip.status, 201, JSON.stringify(zip.body));
  assert.match(zip.body.s3Key, /^Mobile App Development\/materials\/\d{8}-\d{6}-Lab-files\.zip$/);
  const zipLesson = await call('/api/admin/media', { body: { ...req, fileName: 'code.zip' }, token: staff });
  assert.equal(zipLesson.status, 400);
  const fresh = await call('/api/admin/media', { body: { courseNumber: 99, courseTitle: 'Cloud / DevOps', moduleNumber: 1, part: 'lesson', fileName: 'a.mp4', size: 5 }, token: staff });
  assert.match(fresh.body.s3Key, /^Cloud DevOps\/Module 01\/videos\//);

  const list = await call('/api/admin/media?courseNumber=7', { method: 'GET', token: staff });
  assert.equal(list.status, 200); assert.equal(list.body.data.length, 4); // lesson, module video, material, zip material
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

test('course photos: a file in S3 course-image/ named after the course (title or number) is its picture', async () => {
  const photo = async (n) => fetch(base + '/api/course-image/' + n, { redirect: 'manual' });
  await db.collection('courses').insertMany([
    { courseNumber: 10, title: 'IoT Applications (ESP32)', courseType: 'portal', coverImage: 'data:image/png;base64,iVBORw0KGgo=' },
    { courseNumber: 11, title: 'No Photo Course', courseType: 'portal' },
  ]);
  assert.equal((await photo(10)).headers.get('content-type'), 'image/png', 'before: the picture stored in the course');
  STORE.set('course-image/IoT Applications (ESP32).jpg', Buffer.from('jpg'));
  STORE.set('course-image/other/IoT Applications (ESP32).jpg', Buffer.from('not in the folder itself'));
  services().courses.forgetCovers();
  const r = await photo(10);
  assert.equal(r.status, 302, 'the S3 file wins over the stored picture');
  assert.equal(r.headers.get('location'), 'https://signed.test/course-image/IoT+Applications+(ESP32).jpg');
  assert.match(r.headers.get('cache-control'), /max-age=600/);
  assert.equal((await photo(11)).status, 404);
  const list = await fetch(base + '/rest/v1/course-catalog', { headers: { Origin: ORIGIN } }).then((x) => x.json());
  assert.equal(list.find((c) => c.courseNumber === 10).content.coverImage, 'https://ingage-lms.s3.ap-south-1.amazonaws.com/course-image/IoT+Applications+(ESP32).jpg', 'straight from S3 (signed on the server)');
  assert.equal(list.find((c) => c.courseNumber === 11).content.coverImage, undefined);

  // Admin → Course photo: course-image/<number>.jpg (a new upload replaces it), shown at once
  const pic = Buffer.from('a jpeg photo');
  const req = { courseNumber: 11, courseTitle: 'No Photo Course', part: 'cover', fileName: 'cover.jpg', size: pic.length };
  assert.equal((await call('/api/admin/media', { body: req, token: learner })).status, 403);
  assert.equal((await call('/api/admin/media', { body: { ...req, fileName: 'x.svg' }, token: staff })).status, 400, 'no svg');
  assert.equal((await call('/api/admin/media', { body: { ...req, size: 6 * 1048576 }, token: staff })).status, 413);
  const s = await call('/api/admin/media', { body: req, token: staff });
  assert.equal(s.status, 201);
  assert.equal(s.body.s3Key, 'course-image/11.jpg');
  assert.equal(signed.at(-1).type, 'image/jpeg');
  const f = await call('/api/admin/media/' + s.body.id + '/file', { method: 'PUT', raw: pic, token: staff });
  assert.equal(f.status, 200);
  assert.match(f.body.imageUrl, /\/api\/course-image\/11\?v=/);
  const r11 = await photo(11);
  assert.equal(r11.status, 302, 'no waiting for the folder to be read again');
  assert.equal(r11.headers.get('location'), 'https://signed.test/course-image/11.jpg');
});

test('lessons from S3: files no lesson uses yet are added by module, nothing else changes', async () => {
  const { moduleOf, titleOf } = await import('../src/services/course-sync.service.js');
  assert.deepEqual(['Slides/Module-02_Session-1_X.pptx', 'Videos/M03-L01-P02_Y.mp4', 'Module 04/videos/a.mp4', 'Videos/Mod 4 - T3.mp4', 'Videos/1. Intro.mp4', 'PPT/Game.pptx'].map(moduleOf), [2, 3, 4, 4, null, null]);
  assert.equal(titleOf('Slides/Module-01_Session-1_Cyber-Foundations-and-DigiLocker.pptx'), 'Cyber Foundations and DigiLocker');
  assert.equal(titleOf('Videos/1. Phishing Threat Intelligence.mp4'), 'Phishing Threat Intelligence');
  assert.equal(titleOf('Videos/M01-L01-P02_Threats_and_Protection.pptx.mp4'), 'Threats and Protection');

  const S = (k) => 'https://ingage-lms.s3.ap-south-1.amazonaws.com/' + k.split('/').map((p) => encodeURIComponent(p).replace(/%20/g, '+')).join('/');
  const courseId = (await db.collection('courses').insertOne({ courseNumber: 40, title: 'Sync Course', courseType: 'portal', moduleCount: 2, isDeleted: false })).insertedId;
  const m1 = (await db.collection('courseModules').insertOne({ courseId, courseNumber: 40, moduleNumber: 1, moduleCode: 'm1', title: 'Basics', lessonCount: 1, quizQuestionCount: 1 })).insertedId;
  const m2 = (await db.collection('courseModules').insertOne({ courseId, courseNumber: 40, moduleNumber: 2, moduleCode: 'm2', title: 'Advanced', lessonCount: 0, quizQuestionCount: null })).insertedId;
  await db.collection('courseLessons').insertOne({ courseId, courseNumber: 40, moduleId: m1, lessonNumber: 1, lessonCode: 'm1s1', type: 'video', title: 'Kept title', fileUrl: S('Sync Course/Videos/M01-L01-P01_intro.mp4') });
  await db.collection('courseQuizQuestions').insertOne({ courseId, courseNumber: 40, moduleId: m1, questionNumber: 1, question: 'Q?', options: ['a', 'b'], correctOption: 1 });
  for (const k of ['Sync Course/Videos/M01-L01-P01_intro.mp4', 'Sync Course/Slides/Module_02_Routing_Part1.pptx', 'Sync Course/Slides/Module_03_Security.pptx', 'Sync Course/Videos/2. Extra demo.mp4', 'Sync Course/notes.txt']) STORE.set(k, Buffer.from('x'));

  assert.equal((await call('/api/admin/s3-sync/40', { method: 'GET', token: learner })).status, 403);
  const plan = await call('/api/admin/s3-sync/40', { method: 'GET', token: staff });
  assert.equal(plan.status, 200);
  assert.equal(plan.body.folder, 'Sync Course');
  assert.deepEqual(plan.body.add.map((f) => [f.file, f.moduleTitle]), [
    ['Slides/Module_02_Routing_Part1.pptx', 'Advanced'], ['Slides/Module_03_Security.pptx', 'Module 3 (new)'], ['Videos/2. Extra demo.mp4', 'More videos & slides (new)']]);
  assert.equal((await db.collection('courseLessons').countDocuments({ courseId })), 1, 'a preview changes nothing');

  const done = await call('/api/admin/s3-sync/40', { body: { apply: true, auto: true }, token: staff });
  assert.equal(done.status, 200);
  assert.equal(done.body.added, 3);
  const rows = await fetch(base + '/rest/v1/course-catalog?courseNumber=40', { headers: { Origin: ORIGIN, Authorization: 'Bearer ' + staff } }).then((x) => x.json());
  const cur = (Array.isArray(rows) ? rows : rows.data || [])[0].content.curriculum;
  assert.deepEqual(cur.map((m) => [m.moduleCode, m.title, (m.lessons || []).map((l) => l.lessonCode + ' ' + l.title)]), [
    ['m1', 'Basics', ['m1s1 Kept title']], ['m2', 'Advanced', ['m2s1 Routing Part 1']], ['m3', 'Module 3', ['m3s1 Security']], ['m4', 'More videos & slides', ['m4s1 Extra demo']]]);
  assert.equal(cur[0].quiz.length, 1, 'the module test is kept');
  assert.equal((await db.collection('courses').findOne({ courseNumber: 40 })).s3AutoSync, true);
  assert.equal((await call('/api/admin/s3-sync/40', { method: 'GET', token: staff })).body.add.length, 0, 'nothing new the second time');
});
