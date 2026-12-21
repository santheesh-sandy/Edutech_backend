// Public website content (/api/website) and staff changes to it, against a temporary in-memory MongoDB:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { seedCourses } from '../scripts/seed-courses.js';
import { seedWebsite } from '../scripts/seed-website.js';
import { StaffMember, Hackathon, User, Course, Coupon } from '../src/models/index.js';

let mongo, client, server, base;
before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'ingage_test_website'));
  const config = readConfig({ JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: 'http://localhost:5173', PUBLIC_API_URL: 'http://127.0.0.1:0' });
  const { app } = createApp({ config, mailer: createMailer(config, () => {}), log: console.error });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  await seedCourses({ quiet: true });
  await seedWebsite({ quiet: true });
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'GET', body, cookie } = {}) {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null, size: t.length, headers: r.headers };
}
async function login(email, staff) {
  const cred = { email, password: 'Passw0rd1' };
  await call('/auth/v1/signup', { method: 'POST', body: cred });
  if (staff) await StaffMember.create({ userId: (await User.findOne({ email }).lean())._id, role: 'admin', createdAt: new Date() });
  const r = await call('/auth/v1/login', { method: 'POST', body: cred });
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const INTERNAL = /"(_id|isActive|sortOrder|createdAt|updatedAt|updatedBy|slugKeywords|slugAliases|keywords|courseNumber|fee|coverImage|isHidden|isDeleted)":/;

test('seeding twice adds nothing and keeps staff changes', async () => {
  const first = async () => (await call('/api/website/hackathons')).body.data.active[0];
  await Hackathon.updateOne({ hackathonCode: (await first()).id }, { $set: { title: 'CHANGED' } });
  assert.equal((await seedWebsite({ quiet: true })).added, 0);
  assert.equal((await first()).title, 'CHANGED');
  await seedWebsite({ quiet: true, force: true });
  assert.notEqual((await first()).title, 'CHANGED');
});

test('page texts and policies are not in the API: they are files of the website', async () => {
  for (const p of ['pages/home', 'pages/layout', 'policies/privacy']) assert.equal((await call('/api/website/' + p)).status, 404, p);
  const none = await call('/api/website/courses/nope-nope');
  assert.equal(none.status, 404);
  assert.equal(none.headers.get('cache-control'), 'no-store', 'a missing page is not cached');
});

test('course lists are short; the full course comes only from its own address', async () => {
  const list = await call('/api/website/courses?type=google');
  assert.equal(list.body.data.length, 5);
  assert.deepEqual(list.body.pagination, { page: 1, size: 50, totalItems: 5, totalPages: 1 });
  assert.ok(list.size < 3000, 'list is ' + list.size);
  assert.equal(list.body.data[0].hero, undefined);
  assert.doesNotMatch(JSON.stringify(list.body), INTERNAL);
  const p2 = await call('/api/website/courses?type=portal&page=2&size=10');
  assert.equal(p2.body.data.length, 9);
  assert.equal(p2.body.data[0].skills.length, 3);
  assert.equal(p2.body.data[0].modules, undefined);
  const one = await call('/api/website/courses/generative-ai');
  assert.ok(one.body.data.hero.title && one.body.data.program.modules.length);
  assert.doesNotMatch(JSON.stringify(one.body), INTERNAL);
  const pbl = await call('/api/website/courses/pcb-design');
  assert.equal(pbl.body.data.path, '/courses/project-based/pcb-design');
});

test('old course addresses still open the right course', async () => {
  const want = {
    gccf: 'google-cloud-computing-foundation', 'gcp-genai': 'generative-ai', 'google-data-analyst': 'google-data-analytics',
    ccna: 'network-engineer', 'cyber-defence': 'google-cyber-security', dba: 'db-administrator',
    'network-essentials': 'network-essentials', 'embedded-systems': 'embedded-systems',
  };
  for (const [a, b] of Object.entries(want)) assert.equal((await call('/api/website/courses/' + a)).body.data?.slug, b, a);
  assert.equal((await call('/api/website/courses/underwater-basket-weaving')).status, 404);
});

test('menu, jobs, hackathons', async () => {
  const m = (await call('/api/courses')).body.data;
  assert.equal(m.length, 26, 'no Google or job role page among the portal courses');
  assert.ok(m.every((c) => c.courseNumber && c.title && c.category) && m.some((c) => c.comingSoon));
  assert.doesNotMatch(JSON.stringify(m), /Payment Test/);
  assert.equal((await call('/api/website/jobs?listingType=career')).body.data.length, 6);
  assert.equal((await call('/api/website/jobs?listingType=apply')).body.data.length, 28);
  const h = (await call('/api/website/hackathons')).body.data;
  assert.equal(h.active.length, 2); assert.equal(h.previous.length, 3);
});

test('search ranks by title and keyword; odd input is safe', async () => {
  const r = (await call('/api/website/search?q=gen%20ai')).body.data;
  assert.match(r[0].title, /gen/i);
  assert.doesNotMatch(JSON.stringify(r), INTERNAL);
  assert.deepEqual((await call('/api/website/search?q=')).body.data, []);
  assert.deepEqual((await call('/api/website/search?q[$ne]=x')).body.data, []);
  assert.equal((await call('/api/website/courses?type[$ne]=x&page=-4&size=9999')).body.pagination.size, 100);
});

test('coupon codes are checked on the server', async () => {
  assert.equal((await call('/api/website/coupons/ingageedutech')).body.data.discountAmount, 100);
  assert.equal((await call('/api/website/coupons/FREE')).status, 404);
  // a code saved with small letters (Admin, Compass) is found whatever is typed; its text is not a pattern
  await Coupon.collection.insertOne({ couponCode: 'Mixed50', discountAmount: 50, isActive: true });
  assert.equal((await call('/api/website/coupons/MIXED50')).body.data.discountAmount, 50);
  assert.equal((await call('/api/website/coupons/mixed50')).body.data.discountAmount, 50);
  assert.equal((await call('/api/website/coupons/' + encodeURIComponent('MIXED.*'))).status, 404);
  assert.equal((await call('/api/website/coupons/' + encodeURIComponent('.*'))).status, 404);
});

test('a coupon can be limited to some courses (e.g. a MIRP-only code): other courses, or no course, are refused', async () => {
  await Coupon.collection.insertOne({ couponCode: 'MIRP500', discountAmount: 500, isActive: true, courseNumbers: [27] });
  const ok = await call('/api/website/coupons/mirp500?course=27');
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.data.discountAmount, ok.body.data.courseNumbers], [500, [27]]);
  const other = await call('/api/website/coupons/MIRP500?course=1');
  assert.deepEqual([other.status, other.body.message], [400, 'This coupon code is not valid for this course.']);
  assert.equal((await call('/api/website/coupons/MIRP500')).status, 400, 'no course given');
  assert.equal((await call('/api/website/coupons/ingageedutech?course=27')).body.data.discountAmount, 100, 'a code for every course still works');
});

test('MIRPDECEMBERLAUNCH (from data/website/coupons.json): ₹2,500 for MIRP and the Silver package only; spaces and capitals do not matter', async () => {
  const c = await call('/api/website/coupons/' + encodeURIComponent('MIRP December Launch') + '?course=27');
  assert.equal(c.status, 200);
  assert.deepEqual([c.body.data.couponCode, c.body.data.fixedPrice, c.body.data.courseNumbers, c.body.data.packageCodes], ['MIRPDECEMBERLAUNCH', 2500, [27], ['silver']]);
  assert.equal((await call('/api/website/coupons/MIRPDECEMBERLAUNCH?course=1')).status, 400, 'other courses');
  assert.equal((await call('/api/website/coupons/mirpdecemberlaunch?for=package&package=silver')).body.data.fixedPrice, 2500);
  assert.equal((await call('/api/website/coupons/MIRPDECEMBERLAUNCH?for=package&package=gold')).status, 400, 'other packages');
  assert.equal((await call('/api/website/coupons/MIRPDECEMBERLAUNCH?for=package')).status, 400, 'a package without its code');
  const { withCoupon } = await import('../src/services/coupon-price.js');
  assert.deepEqual(await withCoupon('mirp december launch', 4999, { courseNumber: 27 }), { amount: 2500, couponCode: 'MIRPDECEMBERLAUNCH', discount: 2499 });
  assert.equal((await withCoupon('MIRPDECEMBERLAUNCH', 1999, { packageCode: 'silver' })).amount, 1999, 'never more than the price without it');
});

test('unchanged answers are not sent again', async () => {
  const a = await call('/api/website/hackathons');
  assert.match(a.headers.get('cache-control'), /max-age=60/);
  const b = await fetch(base + '/api/website/hackathons', { headers: { 'If-None-Match': a.headers.get('etag'), 'Cache-Control': 'max-age=0' } });
  assert.equal(b.status, 304);
});

// ---- one collection for the portal's courses and the public pages ----
const table = (body, cookie) => call('/rest/v1/course-catalog', { method: 'PUT', body, cookie });
const coursePage = async (slug) => (await call('/api/website/courses/' + slug));

test('a portal course and its public page are one record: same price, title, length and modules', async () => {
  const c = await Course.findOne({ courseNumber: 7 }).lean(), p = (await coursePage('mobile-app-development')).body.data;
  assert.deepEqual([p.title, p.price, p.duration, p.courseType, p.comingSoon], [c.title, 4999, '40 Hours', 'portal', undefined]);
  assert.equal(p.modules.length, c.moduleCount);
  assert.equal(p.projects.length, c.capstoneCount);
  assert.equal(p.originalPrice, undefined);
  assert.doesNotMatch(JSON.stringify(p), INTERNAL);
  assert.doesNotMatch(JSON.stringify(p), /amazonaws|"question"|correctOption|fileUrl/);
  const soon = (await coursePage('ui-ux-design')).body.data; // no curriculum yet: the page keeps its outline
  assert.equal(soon.comingSoon, true); assert.equal(soon.modules.length, 5); assert.equal(soon.projects.length, 3);
});

test('Google and job role pages never appear, sell or open in the portal', async () => {
  const cookie = await login('boss2@example.test', true);
  const rows = (await call('/rest/v1/course-catalog')).body;
  assert.equal(rows.length, 27);
  assert.doesNotMatch(JSON.stringify(rows), /"(slug|pageImage|pageDescription|courseType)":/);
  assert.equal((await call('/api/courses')).body.filter?.((c) => c.courseNumber >= 900001).length ?? 0, 0);
  assert.doesNotMatch(JSON.stringify((await call('/api/courses')).body), /Network Engineering/);
  const over = await table({ courseNumber: 900001, content: { title: 'X' } }, cookie);
  assert.equal(over.status, 403, JSON.stringify(over.body));
});

test('Admin: a new course gets a public page; edits show there; old addresses keep working', async () => {
  const cookie = await login('boss3@example.test', true);
  const data = { title: 'Cloud & DevOps Basics', category: 'Cloud', durationHours: 30, fee: 1999, summary: 'Short text', learningOutcomes: ['Use Linux', 'Ship code'], skills: ['AWS'], projectOutcomes: [], curriculum: [] };
  const save = (courseNumber, content) => table({ courseNumber, content }, cookie);
  assert.equal((await save(101, data)).status, 200);
  let p = (await coursePage('cloud-and-devops-basics')).body.data;
  assert.deepEqual([p.title, p.price, p.duration, p.description, p.modules.length], [data.title, 1999, '30 Hours', 'Short text', 2]);
  assert.equal(p.image, undefined);
  await save(101, { ...data, coverImage: 'data:image/png;base64,iVBORw0KGgo=' });
  p = (await coursePage('cloud-and-devops-basics')).body.data;
  assert.match(p.image, /\/api\/course-image\/101\?v=[0-9a-z]+$/);
  // a save that does not mention the page keeps it
  await save(101, { ...data, fee: 2500 });
  assert.equal((await coursePage('cloud-and-devops-basics')).body.data.price, 2500);
  // a changed address: the old one still opens the page
  assert.equal((await save(101, { ...data, slug: 'devops' })).status, 409, 'a job role page has this name');
  await save(101, { ...data, slug: 'devops-intro', pageDescription: 'Long text', curriculum: undefined });
  p = (await coursePage('cloud-and-devops-basics')).body.data;
  assert.deepEqual([p.slug, p.description, p.modules.map((m) => m.title)], ['devops-intro', 'Long text', data.learningOutcomes]);
  assert.equal((await save(101, { ...data, slug: 'Bad Address!' })).status, 400);
  assert.equal((await save(101, { ...data, slug: 'pcb-design' })).status, 409);
  // same title again: its own address
  await save(102, { ...data, title: 'DevOps' });
  assert.equal((await coursePage('devops-2')).status, 200);
  // hidden, or no address: no page
  await save(101, { ...data, isHidden: true });
  assert.equal((await coursePage('devops-intro')).status, 404);
  await save(102, { ...data, title: 'DevOps', slug: '' });
  assert.equal((await coursePage('devops-2')).body.data.slug, 'devops-engineer', 'an unknown address opens the closest page, as before');
});

test('staff API for program pages: only Google and job role pages', async () => {
  const cookie = await login('boss4@example.test', true), url = '/api/admin/website/courses';
  assert.equal((await call(url)).status, 401);
  assert.equal((await call(url, { cookie: await login('visitor@example.test') })).status, 403);
  const list = (await call(url + '?size=100', { cookie })).body;
  assert.equal(list.pagination.totalItems, 16);
  const add = await call(url, { method: 'POST', cookie, body: { courseType: 'google', title: 'New Program', slug: 'new-program', fee: 499 } });
  assert.equal(add.status, 201); assert.equal(add.body.data.courseNumber, 900017);
  assert.equal((await call(url, { method: 'POST', cookie, body: { courseType: 'google', title: 'B', slug: 'pcb-design' } })).status, 409);
  assert.equal((await call(url, { method: 'POST', cookie, body: { courseType: 'portal', title: 'B', slug: 'b' } })).status, 400);
  const portal = await Course.findOne({ courseNumber: 2 }).lean();
  assert.equal((await call(url + '/' + portal._id, { method: 'PUT', cookie, body: { title: 'Hacked' } })).status, 404);
  assert.equal((await call(url + '/' + portal._id, { method: 'DELETE', cookie })).status, 404);
  assert.equal((await call(url + '/' + add.body.data.id, { method: 'PUT', cookie, body: { $set: { a: 1 } } })).status, 400);
  assert.equal((await call(url + '/' + add.body.data.id, { method: 'PUT', cookie, body: { isHidden: true } })).status, 200);
  assert.equal((await coursePage('new-program')).status, 404);
  assert.equal((await call(url + '/' + add.body.data.id, { method: 'DELETE', cookie })).status, 204);
});

test('an existing database gets the page fields once; an address staff removed stays removed', async () => {
  const PAGE = { slug: '', courseType: '', pageImage: '', sortOrder: '', level: '', pageDescription: '' };
  await Course.updateOne({ courseNumber: 5 }, { $unset: PAGE, $set: { fee: 1234 } });
  await seedCourses({ quiet: true });
  const p = (await coursePage('digital-twin')).body.data;
  assert.equal(p.price, 1234);
  await Course.updateOne({ courseNumber: 5 }, { $set: { slug: '' } });
  await seedCourses({ quiet: true });
  assert.equal((await coursePage('digital-twin')).status, 404);
});

test('marking a course deleted with no content keeps its lessons and page for a restore', async () => {
  const cookie = await login('boss5@example.test', true);
  const before = await Course.findOne({ courseNumber: 9 }).lean();
  assert.equal((await table({ courseNumber: 9, content: {}, isDeleted: true }, cookie)).status, 200);
  assert.equal((await coursePage('industrial-robot-programming')).status, 404);
  assert.equal((await table({ courseNumber: 9, isDeleted: false }, cookie)).status, 200);
  const p = (await coursePage('industrial-robot-programming')).body.data;
  assert.deepEqual([p.title, p.modules.length], [before.title, before.moduleCount]);
});

test('Delete forever erases the course with its modules, lessons, quiz, capstones and files; learners block it', async () => {
  const cookie = await login('boss6@example.test', true);
  const { default: mongoose } = await import('mongoose');
  const { bucket } = await import('../src/config/database.js');
  const { CourseMediaFile, LearnerEnrollment } = await import('../src/models/index.js');
  const db = mongoose.connection.db;
  const gone = (body) => call('/rest/v1/course-catalog', { method: 'DELETE', body, cookie });
  const c = await Course.findOne({ courseNumber: 11 }).lean();
  const count = async () => Promise.all(['courseModules', 'courseLessons', 'courseQuizQuestions', 'courseCapstoneProjects'].map((n) => db.collection(n).countDocuments({ courseId: c._id })));
  assert.ok((await count())[0] > 0 && (await count())[1] > 0, 'the course has modules and lessons');
  await CourseMediaFile.create({ courseNumber: 11, part: 'cover', s3Key: 'course-image/11.jpg', status: 'uploaded' });
  await new Promise((ok, bad) => bucket('course-media').openUploadStream('c11/intro.mp4').on('finish', ok).on('error', bad).end(Buffer.from('x')));

  assert.equal((await call('/rest/v1/course-catalog', { method: 'DELETE', body: { ids: [11] }, cookie: await login('learner6@example.test') })).status, 403);
  await Course.collection.updateOne({ courseNumber: 999999 }, { $set: { courseType: 'portal', listType: 'jobs', jobs: [1] } }, { upsert: true });
  assert.equal((await gone({ ids: [999999] })).status, 400, 'job listings are never erased');
  assert.deepEqual((await Course.findOne({ courseNumber: 999999 }).lean()).jobs, [1]);
  const e = await LearnerEnrollment.create({ userId: new mongoose.Types.ObjectId(), courseNumber: 11 });
  const blocked = await gone({ ids: [11] });
  assert.equal(blocked.status, 409); assert.match(blocked.body.message, /1 learner is enrolled/);
  assert.equal((await count())[1] > 0, true, 'nothing was removed');
  await LearnerEnrollment.deleteOne({ _id: e._id });

  assert.equal((await gone({ ids: [11] })).status, 200);
  assert.deepEqual(await count(), [0, 0, 0, 0], 'no module, lesson, quiz question or capstone is left');
  assert.equal(await CourseMediaFile.countDocuments({ courseNumber: 11 }), 1, 'no AWS keys in tests: the file is still in S3, so its record is kept to find it later');
  assert.equal((await bucket('course-media').find({ filename: /^c11\// }).toArray()).length, 0, 'its GridFS files are removed');
  const left = await Course.findOne({ courseNumber: 11 }).lean();
  assert.deepEqual([left.isDeleted, left.title, left.slug, left.moduleCount], [true, undefined, undefined, undefined], 'only a deleted marker stays');
  const row = (await call('/rest/v1/course-catalog?courseNumber=11')).body;
  assert.deepEqual(row, [{ courseNumber: 11, content: { deletedForever: true }, isDeleted: true }], 'browsers learn it is deleted and drop their copies');
});

test('Delete forever on a course added in Admin removes its document too, with its modules and lessons', async () => {
  const cookie = await login('boss8@example.test', true);
  const { default: mongoose } = await import('mongoose');
  const db = mongoose.connection.db;
  const _id = (await db.collection('courses').insertOne({ courseNumber: 4321, title: 'Admin course', courseType: 'portal', isBuiltIn: false })).insertedId;
  await db.collection('courseModules').insertOne({ courseId: _id, courseNumber: 4321, moduleNumber: 1, title: 'M1' });
  await db.collection('courseLessons').insertOne({ courseId: _id, courseNumber: 4321, lessonNumber: 1, title: 'L1' });
  assert.equal((await call('/rest/v1/course-catalog', { method: 'DELETE', body: { ids: [4321] }, cookie })).status, 200);
  assert.equal(await db.collection('courses').countDocuments({ courseNumber: 4321 }), 0, 'no marker: the course document is gone');
  assert.deepEqual(await Promise.all(['courseModules', 'courseLessons'].map((n) => db.collection(n).countDocuments({ courseId: _id }))), [0, 0]);
  assert.deepEqual((await call('/rest/v1/course-catalog?courseNumber=4321')).body, []);
});

test('a course hidden with 1 (as the seed stores flags) is left out of the menu, lists and its page; 0 is shown', async () => {
  const { default: mongoose } = await import('mongoose');
  const db = mongoose.connection.db;
  const pcb = await db.collection('courses').findOne({ slug: 'pcb-design' });
  await db.collection('courses').updateOne({ _id: pcb._id }, { $set: { isHidden: 1 } });
  assert.equal((await call('/api/website/courses/pcb-design')).status, 404);
  assert.ok(!(await call('/api/courses')).body.data.some((c) => c.courseNumber === pcb.courseNumber), 'menu');
  await db.collection('courses').updateOne({ _id: pcb._id }, { $set: { isHidden: 0 } });
  assert.equal((await call('/api/website/courses/pcb-design')).status, 200);
  assert.ok((await call('/api/courses')).body.data.some((c) => c.courseNumber === pcb.courseNumber));
});
