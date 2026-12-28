// Courses with S3 videos (who gets links) and CCAvenue payments, against a temporary in-memory MongoDB:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { fromFlat } from '../src/models/flat-fields.js';
import { encrypt, decrypt, gatewayUrl, createPaymentService } from '../src/services/payment.service.js';
import { seedCourses } from '../scripts/seed-courses.js';
import { seedWebsite } from '../scripts/seed-website.js';
import { LearnerProgress, StaffMember, OnlinePayment, Course, StudentRecord, PaymentError, LearnerEnrollment, Coupon } from '../src/models/index.js';
import { saveEnrollments, enrollmentListOf } from '../src/models/learner-enrollments.js';
import { toObjectId } from '../src/utils/ids.js';
import { startDay, hasStarted } from '../src/services/course-start.js';
import jwt from 'jsonwebtoken';
import { financialYear, nextInvoiceNumber } from '../src/services/invoice-number.js';

const ORIGIN = 'http://localhost:5173';
test('CCAvenue local test checkout uses the Vite proxy and preserves explicit and hosted settings', () => {
  const env = { CCAVENUE_ENV: 'test', SITE_URL: ORIGIN, PUBLIC_API_URL: 'http://localhost:8787' };
  const local = readConfig(env);
  assert.equal(local.ccavenue.publicUrl, ORIGIN);
  assert.equal(local.publicUrl, env.PUBLIC_API_URL);
  assert.equal(local.ccavenue.live, false);
  assert.equal(readConfig({ ...env, CCAVENUE_PUBLIC_URL: 'https://checkout.example.test/' }).ccavenue.publicUrl, 'https://checkout.example.test');
  assert.equal(readConfig(env).ccavenue.popup, false, 'straight to CCAvenue\'s page unless CCAVENUE_POPUP=on');
  assert.equal(readConfig({ ...env, CCAVENUE_POPUP: 'on' }).ccavenue.popup, true);
  assert.equal(readConfig({ ...env, PUBLIC_API_URL: 'https://api.example.test' }).ccavenue.publicUrl, '');
  assert.throws(() => readConfig({ ...env, CCAVENUE_PUBLIC_URL: 'https://example.test/path' }), /CCAVENUE_PUBLIC_URL/);
  assert.throws(() => readConfig({ ...env, CCAVENUE_ENV: 'live', CCAVENUE_PUBLIC_URL: ORIGIN }), /CCAVENUE_PUBLIC_URL/);
});
const WK = 'ABCDEF0123456789ABCDEF0123456789'; // test working key
let mongo, client, server, base, config, services;

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'ingage_test2'));
  config = readConfig({
    JWT_SECRET: 'y'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0', SITE_URL: 'https://site.test',
    CCAVENUE_MERCHANT_ID: '123456', CCAVENUE_ACCESS_CODE: 'AVTEST00AA00AA', CCAVENUE_WORKING_KEY: WK, CCAVENUE_POPUP: 'on',
    AWS_ACCESS_KEY_ID: 'AKIATESTTESTTESTTEST', AWS_SECRET_ACCESS_KEY: 'testsecret/testsecret/testsecret12345678', AWS_S3_BUCKET: 'ingage-lms', AWS_REGION: 'ap-south-1',
  });
  const made = createApp({ config, mailer: createMailer(config, () => {}), log: () => {} }), app = made.app;
  services = made.services;
  services.s3.list = async () => []; // the test AWS keys are fake: no S3 course-image/ files
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  config.publicUrl = base;
  await seedCourses({ quiet: true });
  await seedWebsite({ quiet: true });
  // the tests buy courses 2, 8 and 9: open them here, whatever the seed file says is live today
  await Course.updateMany({ courseNumber: { $in: [2, 8, 9] } }, { $set: { comingSoon: 0 } });
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'POST', body, token, form, headers: extra } = {}) {
  const h = { Origin: ORIGIN };
  if (token) h.Authorization = 'Bearer ' + token;
  let b;
  if (form) { h['Content-Type'] = 'application/x-www-form-urlencoded'; b = new URLSearchParams(form).toString(); }
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await fetch(base + path, { method, headers: { ...h, ...extra }, body: b, redirect: 'manual' });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  const out = { status: r.status, body: j, headers: r.headers };
  out.body = withTokens(out);
  return out;
}
// the login is in HttpOnly cookies only: read them from Set-Cookie so tests can call the API as that browser
function cookiesOf(r) {
  const o = {};
  for (const c of (r.headers.getSetCookie ? r.headers.getSetCookie() : [])) { const [kv] = c.split(';'); const i = kv.indexOf('='); o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); }
  return o;
}
const withTokens = (res) => { const c = cookiesOf(res); return res.body && typeof res.body == 'object' && c.ig_at ? { ...res.body, access_token: c.ig_at, refresh_token: c.ig_rt } : res.body; };

// sign-up does not sign in: sign up, then log in
const signup = async (email) => { await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1' } }); return (await call('/auth/v1/login', { body: { email, password: 'Passw0rd1' } })).body; };
// S3 addresses that would work for ever (no signature) / signed S3 links (they expire)
const s3Links = (x) => (JSON.stringify(x).match(/https:\/\/[^"]*amazonaws\.com\/[^"?]*(?="|\?(?![^"]*X-Amz-Signature))/g) || []).length;
const mediaLinks = (x) => JSON.stringify(x).match(/https:\/\/ingage-lms\.s3\.ap-south-1\.amazonaws\.com\/[^"]+X-Amz-Signature=[^"]+/g) || [];

let learner, other, staff;
// an /api/media token as the server made them before signed S3 links (course 2's folder "PCB+Design")
const mediaTokenOf = async (who, c) => jwt.sign({ c, u: who.user.id, p: ['PCB+Design'] }, config.jwtSecret, { algorithm: 'HS256', expiresIn: 3600 });

test('seed: every course is in MongoDB, seeding again keeps edits', async () => {
  const again = await seedCourses({ quiet: true });
  assert.equal(again.added, 0, 'second seed adds nothing');
  const list = await call('/api/courses', { method: 'GET' });
  assert.equal(list.status, 200);
  assert.ok(list.body.data.every((c) => Object.keys(c).every((k) => ['courseNumber', 'title', 'category', 'comingSoon', 'learningStartsOn'].includes(k))), 'only what the menu shows');
  assert.ok(list.body.data.length >= 20);
  const pcb = list.body.data.find((c) => c.courseNumber === 2);
  assert.match(pcb.title, /PCB/);
  learner = await signup('learner@example.test');
  other = await signup('other@example.test');
  staff = await signup('staff@example.test');
  await StaffMember.create({ userId: toObjectId(staff.user.id), role: 'admin', createdAt: new Date() });
});

test('videos: no S3 link for visitors or learners not enrolled; titles still shown, quiz questions only counted', async () => {
  for (const tok of [undefined, other.access_token]) {
    const rows = await call('/rest/v1/course-catalog', { method: 'GET', token: tok });
    assert.equal(rows.status, 200);
    assert.match(rows.headers.get('cache-control'), /no-store/, 'answer differs per learner: never cached');
    assert.equal(s3Links(rows.body), 0, 'no S3 address leaks');
    assert.equal(mediaLinks(rows.body).length, 0);
    const pcb = rows.body.find((r) => r.courseNumber === 2);
    assert.ok(pcb.content.curriculum[0].lessons[0].title, 'lesson title kept');
    assert.equal(pcb.content.curriculum[0].lessons[0].fileUrl, '', 'lesson link empty');
    const quiz = rows.body.flatMap((r) => r.content.curriculum || []).flatMap((m) => m.quiz || []);
    assert.ok(quiz.length > 100, 'the number of questions is kept');
    assert.ok(quiz.every((x) => x.question === '' && x.correctOption === 0 && x.options.join('') === ''), 'no question, option or answer');
    // asking for one course hides them too
    const q = await call('/rest/v1/course-catalog?courseNumber=1', { method: 'GET', token: tok });
    assert.equal(q.body.length, 1);
    assert.equal(q.body[0].content.mediaBaseUrl, '');
  }
});

test('videos: an enrolled learner gets signed S3 links (straight to AWS); the old /api/media links still work', async () => {
  await LearnerProgress.updateOne({ userId: toObjectId(learner.user.id) }, { $set: { enrollments: [{ courseNumber: 2, transactionId: 't', amountPaid: 1 }] } }, { upsert: true });
  const rows = await call('/rest/v1/course-catalog', { method: 'GET', token: learner.access_token });
  const pcb = rows.body.find((r) => r.courseNumber === 2), ev = rows.body.find((r) => r.courseNumber === 8);
  assert.equal(s3Links(pcb), 0, 'no S3 address without a signature');
  const links = mediaLinks(pcb);
  assert.ok(links.length > 10, 'PCB lessons have signed S3 links');
  const signedVideo = new URL(links.find((l) => /Videos/.test(l)));
  assert.match(decodeURIComponent(signedVideo.pathname), /^\/PCB Design\/Videos\//);
  assert.equal(+signedVideo.searchParams.get('X-Amz-Expires'), 6 * 3600, 'valid for MEDIA_LINK_HOURS');
  assert.deepEqual(mediaLinks((await call('/rest/v1/course-catalog', { method: 'GET', token: learner.access_token })).body.find((r) => r.courseNumber === 2)), links, 'the same links when asked again');
  assert.equal(mediaLinks(ev).length, 0, 'not enrolled in EV: no links there');
  const asked = (r) => r.content.curriculum.flatMap((m) => m.quiz || []).filter((x) => x.question);
  assert.ok(asked(pcb).length > 0 && asked(pcb)[0].options.length > 1, 'full quiz for an enrolled learner');
  assert.equal(asked(ev).length, 0, 'quiz of another course stays locked');
  // an /api/media link (pages opened before this change, course 1's folder) still opens S3
  const token = await mediaTokenOf(learner, 2);
  const keyPath = decodeURIComponent(signedVideo.pathname.slice(1)).split('/').map((x) => encodeURIComponent(x).replace(/%20/g, '+')).join('/');
  const video = `/api/media/${token}/${keyPath}`;
  const open = await call(video, { method: 'GET' });
  assert.equal(open.status, 302);
  const to = new URL(open.headers.get('location'));
  assert.equal(to.host, 'ingage-lms.s3.ap-south-1.amazonaws.com');
  assert.ok(to.searchParams.get('X-Amz-Signature'), 'signed S3 link (AWS keys set)');
  assert.match(decodeURIComponent(to.pathname), /^\/PCB Design\/Videos\//, 'key decoded from the link');
  // the token only opens this course's folder, and an edited / bad token is refused
  assert.equal((await call(`/api/media/${token}/Cyber+Security/x.mp4`, { method: 'GET' })).status, 403);
  assert.equal((await call(`/api/media/${token}x/PCB+Design/x.mp4`, { method: 'GET' })).status, 403);
  assert.equal((await call(`/api/media/${token}/PCB+Design/../Cyber/x.mp4`, { method: 'GET' })).status, 403);
  assert.equal((await call(`/api/media/${token}/PCB+Design/%2e%2e/Cyber/x.mp4`, { method: 'GET' })).status, 403, 'encoded .. refused');
  assert.ok([400, 403].includes((await call(`/api/media/${token}/PCB+Design/%E0%A4%A/x.mp4`, { method: 'GET' })).status), 'bad encoding refused');
});

test('a course on sale before it starts: can be bought, lessons and questions open on the day (India time), staff see them', async () => {
  assert.equal(startDay(27, undefined), '2027-01-02', 'MIRP'); assert.equal(startDay(27, ''), ''); assert.equal(startDay(2, undefined), ''); assert.equal(startDay(2, 'soon'), '');
  for (const n of [1, 2, 4, 6, 7, 8, 10, 11, 13, 14, 16, 20, 105, 106, 107, 108]) assert.ok(hasStarted(n, undefined, 0), n + ' is open now');
  for (const n of [3, 5, 9, 12, 15, 17, 18, 19, 21, 22, 23, 24, 25, 103, 104]) assert.equal(startDay(n, undefined), '2027-01-10', 'course ' + n);
  assert.equal(startDay(5, ''), '', 'cleared in Admin: open'); assert.equal(startDay(5, '2027-02-01'), '2027-02-01', 'the date from Admin counts');
  assert.equal(startDay(999998, undefined), '', 'site settings and website pages have no start');
  assert.equal(hasStarted(27, undefined, Date.parse('2027-01-01T18:29:59Z')), false); assert.equal(hasStarted(27, undefined, Date.parse('2027-01-01T18:30:00Z')), true);
  const see = async (who) => (await call('/rest/v1/course-catalog', { method: 'GET', token: who.access_token })).body.find((r) => r.courseNumber === 2).content;
  const questions = (c) => c.curriculum.flatMap((m) => m.quiz || []).filter((x) => x.question).length;
  const from = async (day) => { await Course.updateOne({ courseNumber: 2 }, { $set: { learningStartsOn: day } }); services.data.forgetCourses(); };
  const day = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  await from(day);
  const mine = await see(learner);
  assert.deepEqual([mine.learningStartsOn, mediaLinks(mine).length, questions(mine)], [day, 0, 0]);
  assert.ok(mine.curriculum[0].lessons[0].title);
  assert.ok(questions(await see(staff)) > 0);
  assert.equal((await call('/api/courses', { method: 'GET' })).body.data.find((c) => c.courseNumber === 2).learningStartsOn, day);
  assert.equal((await call('/api/payments/ccavenue/order', { body: { courseNumber: 2 }, token: other.access_token })).status, 200, 'on sale'); await OnlinePayment.deleteMany({ courseNumber: 2 });
  // opened early for one learner (npm run open-early): stays so after their progress is saved; not for anyone else
  const early = async (on) => { await LearnerEnrollment.updateOne({ userId: learner.user.id, courseNumber: 2 }, on ? { $set: { opensEarly: true } } : { $unset: { opensEarly: 1 } }); };
  const uid = toObjectId(learner.user.id), save = async (done) => saveEnrollments(uid, (await enrollmentListOf(uid)).map((e) => ({ ...e, completedLessons: done })));
  await save([]); await early(true); await save(['m1s1']);
  const now = await see(learner);
  assert.equal(now.learningStartsOn, ''); assert.ok(questions(now) > 0 && mediaLinks(now).length > 10);
  const wait = await see(other); assert.deepEqual([wait.learningStartsOn, mediaLinks(wait).length, questions(wait)], [day, 0, 0]);
  await early(false); assert.equal((await see(learner)).learningStartsOn, day);
  for (const open of ['2026-01-01', '']) { await from(open); const c = await see(learner); assert.ok(questions(c) > 0 && mediaLinks(c).length > 10, open); }
  await Course.updateOne({ courseNumber: 2 }, { $unset: { learningStartsOn: 1 } }); services.data.forgetCourses();
});

test('videos: staff get links for every course (Admin)', async () => {
  const rows = await call('/rest/v1/course-catalog', { method: 'GET', token: staff.access_token });
  assert.ok(mediaLinks(rows.body.find((r) => r.courseNumber === 8)).length > 0);
  const c1 = rows.body.find((r) => r.courseNumber === 1).content;
  assert.match(c1.mediaBaseUrl, /\/api\/media\/.+\/IT\+Network\+System\+Administrator\/$/);
  assert.equal(typeof c1.mediaFiles, 'object', 'course 1: its folder files with signed links (none listed in this test)');
});

test('Admin saving a course keeps the permanent S3 addresses', async () => {
  const rows = await call('/rest/v1/course-catalog', { method: 'GET', token: staff.access_token });
  const pcb = rows.body.find((r) => r.courseNumber === 2);
  pcb.content.title = 'PCB Design & Testing (edited)';  pcb.content.learningStartsOn = '';
  const up = await call('/rest/v1/course-catalog', { method: 'PUT', body: { courseNumber: 2, content: pcb.content, isDeleted: false }, token: staff.access_token });
  assert.equal(up.status, 200);
  const { Course } = await import('../src/models/index.js');
  const saved = await Course.findOne({ courseNumber: 2 }).lean();
  assert.equal(saved.title, 'PCB Design & Testing (edited)');  assert.equal(saved.learningStartsOn, '', 'an emptied start date stays empty');
  assert.equal(saved.content, undefined, 'flat: no wrapper object');
  assert.equal(saved.curriculum, undefined, 'modules are in their own collection');
  const { CourseModule, CourseLesson } = await import('../src/models/index.js');
  const lessons = await CourseLesson.find({ courseId: saved._id }).sort({ lessonNumber: 1 }).lean();
  assert.equal(await CourseModule.countDocuments({ courseId: saved._id }), saved.moduleCount);
  assert.ok(lessons[0].lessonCode && lessons[0].title, 'lessons stored one per document with full names');
  assert.equal(JSON.stringify(lessons).includes('/api/media/'), false, 'no media links stored');
  assert.ok(s3Links(lessons) > 10, 'S3 addresses kept');
});

test('Admin saving from a visitor copy of a course never loses the quiz', async () => {
  const get = (token) => call('/rest/v1/course-catalog', { method: 'GET', token }).then((r) => r.body.find((x) => x.courseNumber === 2).content);
  const before = await get(staff.access_token), locked = await get(undefined);
  assert.ok(locked.curriculum.some((m) => (m.quiz || []).some((x) => x.isLocked)));
  const save = (content) => call('/rest/v1/course-catalog', { method: 'PUT', body: { courseNumber: 2, content, isDeleted: false }, token: staff.access_token });
  assert.equal((await save({ ...before, curriculum: before.curriculum.map((m, n) => ({ ...m, quiz: locked.curriculum[n].quiz })) })).status, 200);
  assert.deepEqual((await get(staff.access_token)).curriculum.map((m) => m.quiz), before.curriculum.map((m) => m.quiz));
  assert.equal((await save({ ...before, curriculum: [{ ...locked.curriculum.find((m) => m.quiz.length), moduleCode: 'unknown' }] })).status, 409);
});

test('course pictures: lists carry a cached picture link, Admin saves keep the stored picture', async () => {
  const pic = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
  await Course.updateOne({ courseNumber: 3 }, { $set: { coverImage: pic } });
  const rows = await call('/rest/v1/course-catalog', { method: 'GET' });
  const link = rows.body.find((r) => r.courseNumber === 3).content.coverImage;
  assert.match(link, /\/api\/course-image\/3\?v=[0-9a-f]{12}$/, 'no picture data inside the list');
  assert.equal(JSON.stringify(rows.body).includes('data:image/png;base64'), false);
  const img = await fetch(link);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /max-age=31536000/);
  assert.equal(Buffer.from(await img.arrayBuffer()).toString('hex'), '89504e470d0a1a0a0000000d49484452');
  assert.equal((await fetch(base + '/api/course-image/424242')).status, 404);
  assert.equal((await fetch(base + '/api/course-image/1%27%20OR%201=1')).status, 404, 'bad id: 404, not a server error');
  // svg is never served from here (a picture that could run script)
  await Course.updateOne({ courseNumber: 4 }, { $set: { coverImage: 'data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64') } });
  assert.equal((await fetch(base + '/api/course-image/4')).status, 404);
  // same list asked again with its tag: 304, nothing sent
  const tag = (await call('/rest/v1/course-catalog', { method: 'GET' })).headers.get('etag');
  const again = await fetch(base + '/rest/v1/course-catalog', { headers: { Origin: ORIGIN, 'If-None-Match': tag, 'Cache-Control': 'no-cache' } });
  assert.equal(again.status, 304);
  // Admin saves the course as it came (with the link): the stored picture stays
  const staffRows = await call('/rest/v1/course-catalog', { method: 'GET', token: staff.access_token });
  const c3 = staffRows.body.find((r) => r.courseNumber === 3);
  const up = await call('/rest/v1/course-catalog', { method: 'PUT', body: { courseNumber: 3, content: c3.content, isDeleted: false }, token: staff.access_token });
  assert.equal(up.status, 200);
  assert.equal((await Course.findOne({ courseNumber: 3 }).lean()).coverImage, pic);
});

test('course catalog: an unchanged list is not sent again to a learner, a saved course shows at once', async () => {
  const get = (token, tag) => fetch(base + '/rest/v1/course-catalog', { headers: { Origin: ORIGIN, Authorization: 'Bearer ' + token, ...(tag ? { 'If-None-Match': tag } : {}) } });
  const first = await get(learner.access_token), tag = first.headers.get('etag');
  assert.match(await first.text(), /X-Amz-Signature=/, 'an enrolled learner has video links');
  assert.equal((await get(learner.access_token, tag)).status, 304);
  const visitor = await (await fetch(base + '/rest/v1/course-catalog', { headers: { Origin: ORIGIN } })).text();
  assert.doesNotMatch(visitor, /X-Amz-Signature=|\/api\/media\//, 'a visitor never gets the links of the learner before');

  const c3 = (await call('/rest/v1/course-catalog', { method: 'GET', token: staff.access_token })).body.find((x) => x.courseNumber === 3);
  const save = (title) => call('/rest/v1/course-catalog', { method: 'PUT', body: { courseNumber: 3, content: { ...c3.content, title }, isDeleted: false }, token: staff.access_token });
  assert.equal((await save('New title now')).status, 200);
  const after = await get(learner.access_token, tag);
  assert.equal(after.status, 200);
  assert.equal((await after.json()).find((x) => x.courseNumber === 3).content.title, 'New title now');
  assert.equal((await save(c3.content.title)).status, 200);
});

test('CCAvenue: the kit\'s AES-256 version: own address, a changed answer is refused', async () => {
  const text = 'order_id=1&amount=10.00', enc = encrypt(text, WK, 'aes-256');
  assert.match(enc, /^[0-9a-f]+$/); assert.equal(enc.length, 2 * (12 + text.length + 16), 'IV + data + check tag');
  assert.notEqual(enc, encrypt(text, WK, 'aes-256'), 'a new IV each time');
  assert.equal(decrypt(enc, WK, 'aes-256'), text);
  const changed = enc.slice(0, 30) + (enc[30] === '0' ? '1' : '0') + enc.slice(31);
  assert.throws(() => decrypt(changed, WK, 'aes-256'));
  assert.throws(() => decrypt('', WK, 'aes-256'));
  assert.equal(gatewayUrl({ live: false, encryption: 'aes-256' }), 'https://test.ccavenue.com/gTransaction.do?command=initiateTransaction');
  assert.equal(gatewayUrl({ live: true, encryption: 'aes-256' }), 'https://secure.ccavenue.com/gTransaction.do?command=initiateTransaction');
  assert.equal(gatewayUrl({ live: false, encryption: 'aes-128' }), 'https://test.ccavenue.com/transaction/transaction.do?command=initiateTransaction');
  assert.throws(() => readConfig({ JWT_SECRET: 'z'.repeat(40), CCAVENUE_ENCRYPTION: 'aes-512' }), /CCAVENUE_ENCRYPTION/);

  // the whole payment with the AES-256 setting
  const gate = { merchantId: '1', accessCode: 'AC', workingKey: WK, live: false, encryption: 'aes-256' };
  const pay = createPaymentService({ config: { ccavenue: gate, programFee: 499, publicUrl: 'http://localhost:8787', siteUrl: 'https://site.test', coupons: {}, minFee: 1 } });
  const o = await pay.createProgramOrder({ name: 'A', email: 'a@example.test', phone: '9876543210', college: 'C', program: 'P' });
  const page = await pay.payPage(o.orderId);
  const req = new URLSearchParams(decrypt(/name="encRequest" value="([0-9a-f]+)"/.exec(page)[1], WK, 'aes-256'));
  assert.equal(req.get('amount'), '499.00'); assert.equal(req.get('order_id'), o.orderId);
  const answer = (version) => encrypt(new URLSearchParams({ order_id: o.orderId, order_status: 'Success', amount: '499.00', currency: 'INR' }).toString(), WK, version);
  assert.match(await pay.handleResponse({ encResp: answer('aes-128') }), /payment-failed/, 'the other version is not accepted');
  assert.match(await pay.handleResponse({ encResp: answer('aes-256') }), /payment-success/);
  await OnlinePayment.deleteOne({ orderNumber: o.orderId });

  // a program that is in the database is charged its own fee, not PROGRAM_FEE
  await Course.create({ courseNumber: 900998, courseType: 'google', title: 'Fee Program', programTitle: 'Fee Program Page', slug: 'fee-program', fee: 2499 });
  const f = await pay.createProgramOrder({ name: 'A', email: 'a@example.test', phone: '9876543210', college: 'C', program: 'Fee Program Page' });
  assert.equal(f.amount, 2499);
  await Course.deleteOne({ courseNumber: 900998 }); await OnlinePayment.deleteOne({ orderNumber: f.orderId });
});

test('CCAvenue: encryption matches the kit (AES-128-CBC, MD5 key, fixed IV)', () => {
  const enc = encrypt('order_id=1&amount=10.00', WK);
  assert.match(enc, /^[0-9a-f]+$/);
  assert.equal(decrypt(enc, WK), 'order_id=1&amount=10.00');
});

test('CCAvenue: order, then a paid response enrols the learner once', async () => {
  assert.equal((await call('/api/payments/ccavenue/order', { body: { courseNumber: 8 } })).status, 401, 'log in first');
  assert.equal((await call('/api/payments/ccavenue/order', { body: { courseNumber: 2 }, token: learner.access_token })).status, 409, 'already enrolled');
  assert.equal((await call('/api/payments/ccavenue/order', { body: { courseNumber: 3 }, token: other.access_token })).status, 400, 'coming-soon / no fee');
  await Course.create({ courseNumber: 900999, courseType: 'google', title: 'Public Program Page', slug: 'public-program-page', fee: 499 });
  assert.equal((await call('/api/payments/ccavenue/order', { body: { courseNumber: 900999 }, token: other.access_token })).status, 400, 'a public program page is not for sale');
  await Course.deleteOne({ courseNumber: 900999 });
  const o = await call('/api/payments/ccavenue/order', { body: { courseNumber: 8, amount: 1, billing: { name: 'Other', phone: '9876543210' } }, token: other.access_token });
  assert.equal(o.status, 200);
  assert.match(o.body.gatewayUrl, /^https:\/\/test\.ccavenue\.com\//);
  assert.equal(o.body.accessCode, 'AVTEST00AA00AA');
  const req = Object.fromEntries(new URLSearchParams(decrypt(o.body.encryptedRequest, WK)));
  assert.equal(req.merchant_id, '123456'); assert.equal(req.order_id, o.body.orderId);
  assert.ok(+req.amount > 1, 'fee comes from the course, not the browser');
  assert.equal(req.redirect_url, base + '/api/payments/ccavenue/response');
  assert.equal(req.payment_option, undefined, 'no button chosen: CCAvenue shows every option');
  // billing fields carry only what CCAvenue's billing page takes
  const ob = await call('/api/payments/ccavenue/order', { body: { courseNumber: 8, billing: { name: 'Dr. R. Kumar (Jr)', phone: '+91 98765-43210', address: 'No.5, 2nd St; "Anna" Nagar', city: 'Chennai-40', state: 'Tamil Nadu', pinCode: '600 040' } }, token: other.access_token });
  const rb = Object.fromEntries(new URLSearchParams(decrypt(ob.body.encryptedRequest, WK)));
  assert.deepEqual([rb.billing_name, rb.billing_tel, rb.billing_address, rb.billing_city, rb.billing_state, rb.billing_zip], ['Dr R Kumar Jr', '9876543210', 'No.5, 2nd St Anna Nagar', 'Chennai', 'Tamil Nadu', '600040']);
  // the button clicked in the portal opens CCAvenue straight on it
  for (const [m, opt] of [['upi', 'OPTUPI'], ['card', 'OPTCRDC'], ['credit', 'OPTCRDC'], ['debit', 'OPTDBCRD'], ['netbanking', 'OPTNBK'], ['nb', 'OPTNBK'], ['Net Banking', 'OPTNBK'], ['bitcoin', undefined]]) {
    const om = await call('/api/payments/ccavenue/order', { body: { courseNumber: 8, paymentMethod: m }, token: other.access_token });
    assert.equal(Object.fromEntries(new URLSearchParams(decrypt(om.body.encryptedRequest, WK))).payment_option, opt, m);
  }
  // the portal's payment popup: CCAvenue iframe checkout
  const of = await call('/api/payments/ccavenue/order', { body: { courseNumber: 8, paymentMethod: 'upi', frame: true }, token: other.access_token });
  assert.equal(Object.fromEntries(new URLSearchParams(decrypt(of.body.encryptedRequest, WK))).integration_type, 'iframe_normal');
  assert.equal(of.body.popup, true); assert.equal(o.body.popup, false);
  assert.equal(req.integration_type, undefined, 'full page unless asked');

  // discount codes: the same rule as the portal (list price less the discount, at least ₹499)
  assert.equal((await call('/api/payments/ccavenue/order', { body: { courseNumber: 9, couponCode: 'NOPE' }, token: other.access_token })).status, 400);
  const oc = await call('/api/payments/ccavenue/order', { body: { courseNumber: 9, couponCode: 'ingage10' }, token: other.access_token });
  const list9 = (await Course.findOne({ courseNumber: 9 }).lean()).fee;
  assert.equal(oc.body.amount, Math.max(499, Math.floor((list9 * 90) / 100)));
  // an Admin coupon (₹ off, any capitals) is taken too; an inactive one is not
  await Coupon.collection.insertMany([{ couponCode: 'Flat300', discountAmount: 300, isActive: true }, { couponCode: 'OLD', discountAmount: 300, isActive: false }]);
  const of2 = await call('/api/payments/ccavenue/order', { body: { courseNumber: 9, couponCode: 'flat300' }, token: other.access_token });
  assert.equal(of2.status, 200);
  assert.equal(of2.body.amount, Math.max(Math.min(499, list9), list9 - 300));
  assert.equal((await call('/api/payments/ccavenue/order', { body: { courseNumber: 9, couponCode: 'old' }, token: other.access_token })).status, 400);

  // a tampered amount is refused (marked failed, no enrolment)
  const o2 = await call('/api/payments/ccavenue/order', { body: { courseNumber: 9 }, token: other.access_token });
  const bad = encrypt(new URLSearchParams({ order_id: o2.body.orderId, order_status: 'Success', amount: '1.00', currency: 'INR' }).toString(), WK);
  const r2 = await call('/api/payments/ccavenue/response', { form: { encResp: bad } });
  assert.equal(r2.status, 303); assert.match(r2.headers.get('location'), /^https:\/\/site\.test\/payment-failed/);
  // inside the popup the result opens in the whole window
  const rf = await fetch(base + '/api/payments/ccavenue/response', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Sec-Fetch-Dest': 'iframe' }, body: new URLSearchParams({ encResp: 'garbage' }).toString() });
  assert.equal(rf.status, 200); assert.equal(rf.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(await rf.text(), /window\.top\.location\.replace\(u\)/);
  assert.equal((await OnlinePayment.findOne({ orderNumber: o2.body.orderId }).lean()).status, 'failed');

  const paid = encrypt(new URLSearchParams({ order_id: o.body.orderId, order_status: 'Success', amount: req.amount, currency: 'INR', tracking_id: '1100000001', bank_ref_no: 'B1', payment_mode: 'UPI' }).toString(), WK);
  const r = await call('/api/payments/ccavenue/response', { form: { encResp: paid } });
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location'), /^https:\/\/site\.test\/payment-success\?order_id=/);
  const st = await LearnerEnrollment.find({ userId: toObjectId(other.user.id) }).lean();
  const ens = Object.fromEntries(st.map((e) => [String(e.courseNumber), e]));
  assert.equal(ens['8'].status, 'active'); assert.ok(ens['8'].startedAt && ens['8'].createdAt, 'own document with its dates');
  assert.ok(await LearnerProgress.exists({ userId: toObjectId(other.user.id) }), 'the progress row the website reads');
  assert.equal(ens['8'].paymentMethod, 'CCAvenue · UPI');
  assert.deepEqual(ens['8'].completedLessons, [], 'no lessons finished yet (the portal needs the list)');
  assert.match(ens['8'].enrolledOn, /^\d{1,2}\/\d{1,2}\/\d{4}$/); assert.equal(ens['8'].transactionId, '1100000001');
  assert.match(ens['8'].invoiceNumber, /^ING\/\d{4}-\d{2}\/\d{4,}$/, 'the invoice number comes from the server series');
  assert.equal(ens['8'].orderNumber, o.body.orderId);
  // the payment result page asks the server: paid, failed, unknown (never more than the status)
  assert.deepEqual((await call('/api/payments/ccavenue/status/' + o.body.orderId, { method: 'GET' })).body, { status: 'paid' });
  assert.deepEqual((await call('/api/payments/ccavenue/status/' + o2.body.orderId, { method: 'GET' })).body, { status: 'failed' });
  assert.deepEqual((await call('/api/payments/ccavenue/status/INGNOSUCHORDER1', { method: 'GET' })).body, { status: 'unknown' });
  assert.deepEqual((await call('/api/payments/ccavenue/status/x%7B%7D', { method: 'GET' })).body, { status: 'unknown' });
  assert.equal(ens['9'], undefined);
  // the same response posted again changes nothing
  const again = encrypt(new URLSearchParams({ order_id: o.body.orderId, order_status: 'Failure', amount: req.amount, currency: 'INR' }).toString(), WK);
  await call('/api/payments/ccavenue/response', { form: { encResp: again } });
  assert.equal((await OnlinePayment.findOne({ orderNumber: o.body.orderId }).lean()).status, 'paid');
  // garbage is refused
  assert.match((await call('/api/payments/ccavenue/response', { form: { encResp: 'zz' } })).headers.get('location'), /payment-failed/);

  const saved = await OnlinePayment.findOne({ orderNumber: o.body.orderId }).lean();
  assert.ok(saved.createdAt, 'the order has its date');
  assert.equal(await OnlinePayment.countDocuments({}), 14, 'course 8, billing order, 8 button orders, popup order, 2 coupon orders (% and Admin ₹), tampered order');
  // now enrolled: the EV videos come with links
  const rows = await call('/rest/v1/course-catalog', { method: 'GET', token: other.access_token });
  assert.ok(mediaLinks(rows.body.find((x) => x.courseNumber === 8)).length > 0);
});

test('CCAvenue: Registration & payment form (no sign-in): price from the program; the course opens by itself when paid', async () => {
  const bad = await call('/api/payments/ccavenue/order', { body: { registration: { name: 'Ravi', email: 'ravi@example.test', phone: '9876543210', college: 'ABC College', course: 'Some Unknown Program' } } });
  assert.equal(bad.status, 400, 'a program that is not sold online is refused');
  const o = await call('/api/payments/ccavenue/order', { body: { registration: { name: 'Ravi', email: 'Ravi@Example.test', phone: '9876543210', college: 'ABC College', course: 'Google Generative AI Program' }, amount: 1 } });
  assert.equal(o.status, 200);
  const req = Object.fromEntries(new URLSearchParams(decrypt(o.body.encryptedRequest, WK)));
  assert.equal(req.amount, '2499.00', 'program price from the server (every Google program is ₹2499)');
  // the Fee Payment form's choice (sent next to the registration) opens CCAvenue on that tab too
  const od = await call('/api/payments/ccavenue/order', { body: { registration: { name: 'Ravi', email: 'ravi@example.test', phone: '9876543210', college: 'ABC College', course: 'Google Generative AI Program' }, paymentMethod: 'debit' } });
  assert.equal(Object.fromEntries(new URLSearchParams(decrypt(od.body.encryptedRequest, WK))).payment_option, 'OPTDBCRD');
  assert.equal(req.payment_option, undefined, 'no choice: every option');
  assert.equal(req.billing_email, 'ravi@example.test');
  const r = await call('/api/payments/ccavenue/response', { form: { encResp: encrypt(new URLSearchParams({ order_id: o.body.orderId, order_status: 'Success', amount: '2499.00', currency: 'INR', tracking_id: '1100000009', bank_ref_no: 'UTR123', payment_mode: 'Net Banking' }).toString(), WK) } });
  assert.match(r.headers.get('location'), /payment-success\?order_id=ING.+&kind=registration/);
  // a Google program: on the student record (the learner's My programs), with what was paid
  const reg = await StudentRecord.findOne({ email: 'ravi@example.test' }).lean();
  assert.match(reg.studentCode, /^ING-\d{6}$/);
  assert.deepEqual([reg.fullName, reg.college, reg.origin, reg.courses, reg.coursePayments.map((p) => [p.courseTitle, p.amount, p.orderNumber])],
    ['Ravi', 'ABC College', 'Fee payment', ['Google Generative AI Program'], [['Google Generative AI Program', 2499, o.body.orderId]]]);
  assert.ok((await OnlinePayment.findOne({ orderNumber: o.body.orderId }).lean()).accessOpenedAt);
});

test('Fee Payment form, portal course: opens at once for the payer; before an account exists it opens at the first sign-in', async () => {
  const c = await Course.findOne({ courseNumber: 8 }).lean();
  const form = (email, token) => call('/api/payments/ccavenue/order', { token, body: { registration: { name: 'Fee Payer', email, phone: '9876543210', course: c.title }, billing: { address: '1 Main Street', city: 'Chennai', state: 'Tamil Nadu', pinCode: '600001', companyName: 'ABC Pvt Ltd', gstNumber: '33ABCDE1234F1Z5', extra: 'x' } } });
  const answer = (o, order_status = 'Success') => call('/api/payments/ccavenue/response', { form: { encResp: encrypt(new URLSearchParams({ order_id: o.body.orderId, order_status, amount: o.body.amount.toFixed(2), currency: 'INR', tracking_id: 'FP' + o.body.orderId.slice(-6), payment_mode: 'UPI' }).toString(), WK) } });
  const signup = async (email) => { await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1', details: { fullName: 'Fee Payer' } } }); return (await call('/auth/v1/login', { body: { email, password: 'Passw0rd1' } })).body; };
  const mine = async (token) => ((await call('/rest/v1/learner-dashboard', { method: 'GET', token })).body.data.progress || { enrollments: [] }).enrollments;
  const courses = (email) => StudentRecord.findOne({ email }).lean().then((s) => s && s.courses);

  // 1. the payer has an account with that email: enrolled the moment CCAvenue confirms, invoice included
  const a = await signup('fee1@example.test'), o1 = await form('Fee1@example.test');
  await answer(o1, 'Failure');
  assert.equal((await mine(a.access_token)).length, 0, 'a failed payment opens nothing');
  assert.equal(await courses('fee1@example.test'), null);
  const o2 = await form('fee1@example.test');
  await answer(o2); await answer(o2);
  const e = await LearnerEnrollment.find({ userId: toObjectId(a.user.id) }).lean();
  assert.deepEqual(e.map((x) => [x.courseNumber, x.amountPaid, x.orderNumber, x.paymentMethod]), [[8, o2.body.amount, o2.body.orderId, 'CCAvenue · UPI']], 'once, even when CCAvenue answers twice');
  assert.match(e[0].invoiceNumber, /^ING\//);
  assert.equal('billing' in e[0], false, 'one flat line in MongoDB');
  assert.deepEqual(fromFlat('billing', e[0]), { name: 'Fee Payer', phone: '9876543210', address: '1 Main Street', city: 'Chennai', state: 'Tamil Nadu', pinCode: '600001', companyName: 'ABC Pvt Ltd', gstNumber: '33ABCDE1234F1Z5' }, 'the billing address and GST details of the form are on the invoice; the college is optional');
  assert.equal((await StudentRecord.findOne({ email: 'fee1@example.test' }).lean()).coursePayments.length, 1);
  assert.equal((await form('fee1@example.test', a.access_token)).status, 409, 'signed in and already has it: not charged again');

  // 2. no account yet: shown to staff as waiting, opened when that email signs up and opens the dashboard
  const o3 = await form('fee2@example.test');
  await answer(o3);
  assert.deepEqual(await courses('fee2@example.test'), [c.title], 'Admin sees the payer at once');
  assert.equal((await OnlinePayment.findOne({ orderNumber: o3.body.orderId }).lean()).accessOpenedAt, null);
  const b = await signup('fee2@example.test');
  assert.deepEqual((await mine(b.access_token)).map((x) => [x.courseNumber, x.amountPaid]), [[8, o3.body.amount]]);
  assert.equal((await mine(b.access_token)).length, 1, 'opened once');

  // 3. signed in, another email on the form without an account: the learner who paid gets it
  const d = await signup('fee3@example.test'), o4 = await form('typo@example.test', d.access_token);
  await answer(o4);
  assert.deepEqual((await mine(d.access_token)).map((x) => x.courseNumber), [8]);
  assert.equal(await courses('typo@example.test'), null, 'nobody else can claim it later');

  // 4. paid again for a course they have: nothing changes, staff are told to refund
  const o5 = await form('fee3@example.test');
  await answer(o5);
  assert.equal((await mine(d.access_token)).length, 1);
  assert.match((await PaymentError.findOne({ orderNumber: o5.body.orderId }).lean()).message, /refund/);

  // Admin → Payments: what was paid on the form without an enrolment (Google programs, payers without an account)
  await StaffMember.create({ userId: toObjectId(b.user.id), role: 'admin' });
  const pays = (await call('/rest/v1/staff-dashboard', { method: 'GET', token: b.access_token })).body.data.payments;
  assert.ok(pays.some((p) => p.courseTitle === 'Google Generative AI Program' && !p.isWaiting));

  // 5. a Google program has no enrolment: its invoice number is on the order, given once, for Admin and the learner
  await Course.create({ courseNumber: 900997, courseType: 'google', title: 'Invoice Program', programTitle: 'Invoice Program Page', slug: 'invoice-program', fee: 2499 });
  const gform = (extra) => call('/api/payments/ccavenue/order', { body: { registration: { name: 'Gita', email: 'gita@example.test', phone: '9876543210', college: 'C', course: 'Invoice Program Page' }, ...extra } });
  const g = await gform(), order = () => OnlinePayment.findOne({ orderNumber: g.body.orderId }).lean();
  await answer(g, 'Failure'); assert.ok(!(await order()).invoiceNumber, 'a failed payment gets no invoice');
  const g2 = await gform(), paidOrder = () => OnlinePayment.findOne({ orderNumber: g2.body.orderId }).lean();
  await answer(g2); const no = (await paidOrder()).invoiceNumber;
  assert.match(no, /^ING\/\d{4}-\d{2}\/\d+$/);
  await answer(g2); assert.equal((await paidOrder()).invoiceNumber, no, 'the same number when CCAvenue answers twice');
  assert.equal(await LearnerEnrollment.countDocuments({ invoiceNumber: no }), 0, 'no other payment has the number');
  const row = (await call('/rest/v1/staff-dashboard', { method: 'GET', token: b.access_token })).body.data.payments.find((p) => p.orderNumber === g2.body.orderId);
  assert.deepEqual([row.invoiceNumber, row.isWaiting, row.amount, row.billing.name], [no, false, 2499, 'Gita']);
  const gita = await signup('gita@example.test'), dash = async (t) => (await call('/rest/v1/learner-dashboard', { method: 'GET', token: t })).body.data.payments;
  assert.deepEqual((await dash(gita.access_token)).map((p) => [p.orderNumber, p.invoiceNumber]), [[g2.body.orderId, no]]);
  assert.deepEqual(await dash(a.access_token), [], 'nobody else sees it');
  // the program form of the website (purpose "program") too
  const w = await createPaymentService({ config: { ccavenue: { merchantId: '1', accessCode: 'AC', workingKey: WK, live: false, encryption: 'aes-128' }, programFee: 499, publicUrl: base, siteUrl: 'https://site.test', coupons: {}, minFee: 1 } }).createProgramOrder({ name: 'Gita', email: 'gita@example.test', phone: '9876543210', college: 'C', program: 'Invoice Program Page' });
  await answer({ body: { orderId: w.orderId, amount: w.amount } });
  assert.match((await OnlinePayment.findOne({ orderNumber: w.orderId }).lean()).invoiceNumber, /^ING\//);
  await Course.deleteOne({ courseNumber: 900997 });
  assert.ok(!pays.some((p) => [o2.body.orderId, o3.body.orderId].includes(p.orderNumber)), 'an enrolment shows its own payment');
  await StaffMember.deleteOne({ userId: toObjectId(b.user.id) });
});

test('CCAvenue off: clear message', async () => {
  const off = readConfig({ JWT_SECRET: 'z'.repeat(40) });
  const p = createPaymentService({ config: off });
  assert.equal(p.ready(), false);
  await assert.rejects(p.createOrder({ uid: 'u' }, { courseNumber: 8 }), /not set up yet/);
});

test('Google programs: one price for the website page, the portal list and the payment', async () => {
  const pay = (course) => call('/api/payments/ccavenue/order', { body: { registration: { name: 'Ravi', email: 'ravi2@example.test', phone: '9876543210', college: 'ABC College', course } } });
  const amount = (o) => new URLSearchParams(decrypt(o.body.encryptedRequest, WK)).get('amount');
  const list = async () => (await call('/api/website/courses?type=google&size=100', { method: 'GET' })).body.data;
  const rows = await list();
  assert.equal(rows.length, 5);
  for (const p of rows) { assert.ok(p.description); assert.equal(p.programCode, undefined); assert.equal(amount(await pay(p.programTitle)), p.price.toFixed(2)); }
  const name = 'Google Data Analytics Program', one = { courseType: 'google', programTitle: name };
  await Course.updateOne(one, { $set: { fee: 599 } });
  assert.equal((await list()).find((p) => p.programTitle === name).price, 599);
  assert.equal(amount(await pay(name)), '599.00');
  await Course.updateOne(one, { $set: { isHidden: true } });
  assert.equal((await pay(name)).status, 400, 'a hidden program is not sold');
  await Course.updateOne(one, { $set: { isHidden: false, fee: 499 } });
});

test('invoice numbers: one unbroken series per financial year (April to March, India time)', async () => {
  assert.equal(financialYear(new Date('2026-12-14T10:00:00Z')), '2026-27');
  assert.equal(financialYear(new Date('2027-03-31T18:00:00Z')), '2026-27', '31 March 11:30 pm in India');
  assert.equal(financialYear(new Date('2027-03-31T18:31:00Z')), '2027-28', '1 April 12:01 am in India');
  assert.equal(financialYear(new Date('2099-06-01T00:00:00Z')), '2099-00');
  const when = new Date('2031-05-01T00:00:00Z'), a = await nextInvoiceNumber(when), b = await nextInvoiceNumber(when);
  assert.equal(a, 'ING/2031-32/1001'); assert.equal(b, 'ING/2031-32/1002');
  const many = await Promise.all(Array.from({ length: 20 }, () => nextInvoiceNumber(when)));
  assert.equal(new Set(many).size, 20, 'no number given twice, even at the same moment');
});

test('payment errors are kept in MongoDB (paymentErrors): CCAvenue problems and what the browser met', async () => {
  await PaymentError.deleteMany({});
  // an answer that cannot be read, an unknown order, a cancelled payment
  await call('/api/payments/ccavenue/response', { form: { encResp: 'zz' } });
  await call('/api/payments/ccavenue/response', { form: { encResp: encrypt(new URLSearchParams({ order_id: 'INGNOPE123456', order_status: 'Success', amount: '1.00', currency: 'INR' }).toString(), WK) } });
  const o = await OnlinePayment.create({ orderNumber: 'INGERRTEST0001', purpose: 'course', courseNumber: 8, amount: 999, email: 'x@example.test', status: 'initiated', createdAt: new Date() });
  await call('/api/payments/ccavenue/response', { form: { encResp: encrypt(new URLSearchParams({ order_id: o.orderNumber, order_status: 'Aborted', amount: '999.00', currency: 'INR', status_message: 'User cancelled', card_number: '4111111111111111' }).toString(), WK) } });
  const rows = await PaymentError.find({}).sort({ createdAt: 1 }).lean();
  assert.equal(rows.length, 3);
  assert.match(rows[0].message, /could not be read/);
  assert.equal(rows[1].orderNumber, 'INGNOPE123456');
  assert.equal(rows[2].orderNumber, o.orderNumber); assert.match(rows[2].message, /cancelled: User cancelled/);
  assert.equal(rows[2].gatewayOrderStatus, 'Aborted'); assert.equal(JSON.stringify(rows[2]).includes('4111'), false, 'no card number kept');
  assert.ok(rows[2].expiresAt > new Date(Date.now() + 300 * 864e5), 'kept about a year');
  // the browser reports what the learner saw; bad reports are refused
  assert.equal((await call('/api/payments/errors', { body: { stage: 'checkout', message: 'Bank page closed', courseNumber: 2, details: { utr: '123', $where: 'x', password: 'p' } } })).status, 201);
  assert.equal((await call('/api/payments/errors', { body: { stage: 'bad stage!', message: 'x' } })).status, 400);
  const b = await PaymentError.findOne({ source: 'browser' }).lean();
  assert.equal(b.stage, 'checkout'); assert.equal(b.courseNumber, 2); assert.equal(b.detailUtr, '123'); assert.deepEqual(Object.keys(b).filter((k) => /^detail/.test(k)), ['detailUtr']);
});
