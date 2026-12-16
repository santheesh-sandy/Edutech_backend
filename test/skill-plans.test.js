// Skill assessment → report → yearly package (Scan QR, Admin approves) → courses opened with the package.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { ALL_MODELS } from '../src/models/index.js';
import { shown, AREAS } from '../src/services/assessment-questions.js';
import { encrypt, createPaymentService } from '../src/services/payment.service.js';

const ORIGIN = 'http://localhost:5173';
let mongo, client, db, server, base, staff, learner, other, svc;

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'ingage_skills'));
  for (const m of ALL_MODELS) await m.createIndexes();
  const config = readConfig({ JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0' });
  const { app, services } = createApp({ config, mailer: createMailer(config, () => {}), log: () => {} });
  svc = services;
  server = app.listen(0); await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port; config.publicUrl = base;
  await db.collection('courses').insertMany([
    { courseNumber: 15, title: 'Network Essentials', courseType: 'portal', fee: 2999 },
    { courseNumber: 12, title: 'Computer Network through LAN & WAN', courseType: 'portal', fee: 3999 },
    { courseNumber: 1, title: 'IT Network System Administrator', courseType: 'portal', fee: 4999 },
    { courseNumber: 11, title: 'Information Network Cabling', courseType: 'portal', fee: 2999, isHidden: true },
    { courseNumber: 6, title: 'Cyber Security Essentials', courseType: 'portal', fee: 4999 },
  ]);
  for (const [email, isStaff] of [['boss@x.test', true], ['kid@x.test', false], ['pal@x.test', false]]) {
    await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1', details: { fullName: 'A' } } });
    if (isStaff) await db.collection('staffMembers').insertOne({ userId: (await db.collection('users').findOne({ email }))._id, role: 'admin', createdAt: new Date() });
  }
  staff = (await call('/auth/v1/login', { body: { email: 'boss@x.test', password: 'Passw0rd1' } })).token;
  learner = (await call('/auth/v1/login', { body: { email: 'kid@x.test', password: 'Passw0rd1' } })).token;
  other = (await call('/auth/v1/login', { body: { email: 'pal@x.test', password: 'Passw0rd1' } })).token;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'POST', body, token } = {}) {
  const h = { Origin: ORIGIN, ...(token ? { Authorization: 'Bearer ' + token } : {}) };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const cookie = (r.headers.getSetCookie() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('ig_at='));
  return { status: r.status, body: await r.json().catch(() => null), token: cookie && decodeURIComponent(cookie.slice(6)) };
}
const get = (path, token) => call(path, { method: 'GET', token });
const PROFILE = { stage: 'College student', goal: 'Get my first job', hours: '5–8 hours' };
const PERSONAL = { fullName: 'Kid Learner', phone: '+91 98765 43210', gender: 'Female', city: 'Chennai', state: 'Tamil Nadu', qualification: 'Bachelor’s degree (UG)', institution: 'Anna University', passingYear: 2026 };
const answersFor = (area, rightCount) => Object.fromEntries(AREAS.find((a) => a.area === area).questions.map((_, i) => {
  const q = shown(area, i);
  return [q.code, i < rightCount ? q.right : (q.right + 1) % q.options.length];
}));

test('skill assessment: questions without answers, scored on the server, report saved for the dashboard', async () => {
  assert.equal((await get('/api/skills/questions')).status, 401, 'signed-in learners only');
  const q = await get('/api/skills/questions', learner);
  assert.equal(q.status, 200);
  assert.equal(q.body.areas.length, 9);
  assert.equal(q.body.profile.length, 3);
  assert.doesNotMatch(JSON.stringify(q.body), /"right"/, 'the right answers stay on the server');
  // the right option is not always the first one shown
  assert.ok(AREAS.flatMap((a) => a.questions.map((_, i) => shown(a.area, i).right)).some((r) => r !== 0));

  const bad = (b) => call('/api/skills', { body: { personal: PERSONAL, ...b }, token: learner });
  assert.equal((await bad({ personal: { ...PERSONAL, phone: '12345' }, profile: PROFILE, areas: ['cyber'] })).status, 400, 'a real mobile number');
  assert.equal((await bad({ personal: { ...PERSONAL, qualification: 'Rocket science' }, profile: PROFILE, areas: ['cyber'] })).status, 400, 'qualification from the list');
  assert.equal((await bad({ profile: PROFILE, areas: [] })).status, 400, 'at least one area');
  assert.equal((await bad({ profile: PROFILE, areas: ['networking', 'cyber', 'iot', 'data'] })).status, 400, 'at most three');
  assert.equal((await bad({ profile: { ...PROFILE, goal: 'Be rich' }, areas: ['cyber'] })).status, 400, 'answers come from the list');

  assert.equal((await get('/api/skills/latest', learner)).body.report, null);
  const r = await call('/api/skills', { token: learner, body: { personal: PERSONAL, profile: PROFILE, areas: ['networking', 'cyber'],
    selfRatings: { networking: 5, cyber: 1 }, answers: { ...answersFor('networking', 4), ...answersFor('cyber', 1) } } });
  assert.equal(r.status, 201);
  const net = r.body.scores.find((s) => s.area === 'networking'), cy = r.body.scores.find((s) => s.area === 'cyber');
  assert.deepEqual([net.correct, net.knowledgePercent, net.percent, net.level], [4, 100, 100, 'Advanced']);
  assert.deepEqual([cy.correct, cy.knowledgePercent, cy.percent, cy.level], [1, 25, 20, 'Beginner']);
  assert.equal(r.body.overallPercent, 60);
  assert.equal(r.body.overallLevel, 'Intermediate');
  // weakest area first; a hidden course (11) is never suggested
  assert.deepEqual(r.body.recommendedCourses.map((c) => c.courseNumber), [6, 1, 12, 15]);
  assert.equal(r.body.recommendedPackage, 'gold', '4 courses → the first package with room for them');
  const saved = await db.collection('skillAssessments').findOne({ email: 'kid@x.test' });
  // flat documents: no objects inside
  const flat = (d) => Object.entries(d).every(([, v]) => v === null || typeof v !== 'object' || v instanceof Date || v._bsontype === 'ObjectId' || (Array.isArray(v) && v.every((x) => typeof x !== 'object')));
  assert.ok(flat(saved), 'skillAssessments has no nested fields');
  assert.equal(saved.goal, 'Get my first job');
  assert.deepEqual([saved.phone, saved.city, saved.passingYear], ['9876543210', 'Chennai', 2026]);
  assert.deepEqual(saved.recommendedCourseNumbers, [6, 1, 12, 15]);
  const scoreRows = await db.collection('skillAssessmentScores').find({ assessmentId: saved._id }).toArray();
  assert.deepEqual(scoreRows.map((x) => [x.area, x.percent, x.level]).sort(), [['cyber', 20, 'Beginner'], ['networking', 100, 'Advanced']]);
  const answerRows = await db.collection('skillAssessmentAnswers').find({ assessmentId: saved._id }).toArray();
  assert.equal(answerRows.length, 8);
  assert.ok(scoreRows.every(flat) && answerRows.every(flat));
  // the report from the flat documents is the same one the learner saw
  const back = (await get('/api/skills/latest', learner)).body.report;
  assert.equal(back.id, String(saved._id));
  assert.deepEqual(back.scores, r.body.scores);
  assert.deepEqual(back.recommendedCourses, r.body.recommendedCourses);
  assert.equal(back.personal.city, 'Chennai');
  // one time only
  const again = await call('/api/skills', { token: learner, body: { personal: PERSONAL, profile: PROFILE, areas: ['cyber'], selfRatings: { cyber: 3 }, answers: answersFor('cyber', 4) } });
  assert.equal(again.status, 409);
  assert.equal(await db.collection('skillAssessments').countDocuments({ email: 'kid@x.test' }), 1);
  assert.equal((await get('/api/skills/latest', other)).body.report, null, 'each learner sees only their own');
});

test('packages: Scan QR, Admin approves, a year starts; courses open up to the package limit', async () => {
  const list = (await get('/api/packages')).body.packages;
  assert.deepEqual(list.map((p) => [p.packageCode, p.price, p.skillCredit, p.effectiveValue, p.courseLimit]),
    [['bronze', 2499, 500, 1999, 1], ['silver', 4999, 1000, 3999, 3], ['gold', 6999, 1500, 5499, 5], ['platinum', 8999, 2000, 6999, 10]]);
  assert.equal(await db.collection('subscriptionPackages').countDocuments(), 5, 'Diamond is kept, not sold');
  assert.equal((await db.collection('subscriptionPackages').findOne({ packageCode: 'diamond' })).isActive, false);

  assert.equal((await call('/api/packages/qr', { body: { packageCode: 'bronze', upiReference: '1234' }, token: learner })).status, 400);
  assert.equal((await call('/api/packages/qr', { body: { packageCode: 'ruby', upiReference: '111122223333' }, token: learner })).status, 400);
  const p = await call('/api/packages/qr', { body: { packageCode: 'bronze', upiReference: '111122223333', billing: { name: 'Kid' } }, token: learner });
  assert.equal(p.status, 201);
  assert.equal(p.body.subscription.status, 'pending');
  assert.equal((await call('/api/packages/qr', { body: { packageCode: 'gold', upiReference: '111122224444' }, token: learner })).status, 409, 'one at a time');
  assert.equal((await call('/api/packages/qr', { body: { packageCode: 'gold', upiReference: '111122223333' }, token: other })).status, 409, 'UTR used');
  assert.equal((await call('/api/packages/unlock', { body: { courseNumber: 6 }, token: learner })).status, 403, 'not active yet');

  // the payment waits in Admin → QR payments like a course payment
  const qr = await db.collection('upiQrPayments').findOne({ upiReference: '111122223333' });
  assert.deepEqual([qr.courseNumber, qr.courseTitle, qr.amount, qr.packageCode, qr.status], [9000001, 'Bronze package', 1999, 'bronze', 'pending'], 'the learner pays the effective value (price − skill credit)');
  assert.equal((await call('/rest/v1/payment-requests/' + qr._id, { method: 'PATCH', body: { status: 'approved' }, token: learner })).status >= 400, true, 'a learner cannot approve');
  const ok = await call('/rest/v1/payment-requests/' + qr._id, { method: 'PATCH', body: { status: 'approved' }, token: staff });
  assert.equal(ok.status, 200);
  await call('/rest/v1/payment-requests/' + qr._id, { method: 'PATCH', body: { status: 'approved' }, token: staff });
  assert.equal(await db.collection('learnerSubscriptions').countDocuments({ email: 'kid@x.test' }), 1, 'approving twice starts one year');
  const m = (await get('/api/packages/mine', learner)).body;
  assert.equal(m.active.status, 'active');
  assert.equal(m.active.paymentMethod, 'UPI (QR)');
  assert.ok(m.active.invoiceNumber);
  assert.ok(Math.abs(new Date(m.active.endsOn) - new Date(m.active.startsOn) - 365 * 86400e3) < 1000);

  // Bronze opens one course
  assert.equal((await call('/api/packages/unlock', { body: { courseNumber: 11 }, token: learner })).status, 400, 'hidden course');
  const u = await call('/api/packages/unlock', { body: { courseNumber: 6 }, token: learner });
  assert.equal(u.status, 201);
  assert.deepEqual(u.body.subscription.coursesUnlocked, [6]);
  assert.equal((await call('/api/packages/unlock', { body: { courseNumber: 6 }, token: learner })).status, 409, 'already open');
  assert.equal((await call('/api/packages/unlock', { body: { courseNumber: 1 }, token: learner })).status, 409, 'Bronze is full');
  const en = await db.collection('learnerEnrollments').findOne({ courseNumber: 6 });
  assert.deepEqual([en.paymentMethod, en.amountPaid, en.packageCode], ['Package · Bronze', 0, 'bronze']);
  // the course stays when the learner's browser saves progress, and the package payment is not a course of its own
  const put = await call('/rest/v1/learning-progress', { method: 'PUT', body: { enrollments: [{ courseNumber: 6, completedLessons: ['m1s1'] }, { courseNumber: 9000001 }] }, token: learner });
  assert.equal(put.status, 200);
  const prog = (await get('/rest/v1/learning-progress?mine=true', learner)).body.data[0].enrollments;
  assert.deepEqual(prog.map((e) => [e.courseNumber, e.completedLessons]), [[6, ['m1s1']]]);

  // Diamond (no longer sold, but a payment already made still starts it): every course
  const uid = (await db.collection('users').findOne({ email: 'pal@x.test' }))._id;
  await svc.skillPlans.activate({ userId: uid, email: 'pal@x.test', packageCode: 'diamond', paymentMethod: 'CCAvenue · UPI', paymentReference: 'T9', orderNumber: 'INGX' });
  for (const n of [15, 12, 1, 6]) assert.equal((await call('/api/packages/unlock', { body: { courseNumber: n }, token: other })).status, 201);

  // a year that has ended: no more courses
  await db.collection('learnerSubscriptions').updateOne({ email: 'kid@x.test' }, { $set: { endsOn: new Date(Date.now() - 1000) } });
  assert.equal((await get('/api/packages/mine', learner)).body.active, null);
  assert.equal((await db.collection('learnerSubscriptions').findOne({ email: 'kid@x.test' })).status, 'expired');

  // Admin list
  assert.equal((await get('/api/admin/skills-packages', learner)).status, 403);
  const a = (await get('/api/admin/skills-packages', staff)).body;
  assert.equal(a.subscriptions.length, 2);
  assert.equal(a.assessments.length, 1);
});

test('a rejected package payment closes its subscription', async () => {
  const p = await call('/api/packages/qr', { body: { packageCode: 'silver', upiReference: '999988887777' }, token: learner });
  assert.equal(p.status, 201);
  const qr = await db.collection('upiQrPayments').findOne({ upiReference: '999988887777' });
  assert.equal((await call('/rest/v1/payment-requests/' + qr._id, { method: 'PATCH', body: { status: 'rejected' }, token: staff })).status, 200);
  assert.equal((await db.collection('learnerSubscriptions').findOne({ qrPaymentId: qr._id })).status, 'rejected');
  assert.equal((await get('/api/packages/mine', learner)).body.pending, false, 'the learner may pay again');
});

test('packages: a database with the old prices (no pricing version) gets the new prices and skill credit once', async () => {
  const { createSkillPlansService } = await import('../src/services/skill-plans.service.js');
  const col = db.collection('subscriptionPackages');
  await col.updateMany({}, { $unset: { pricingVersion: '', skillCredit: '' } });
  await col.updateOne({ packageCode: 'bronze' }, { $set: { price: 499 } });
  await col.updateOne({ packageCode: 'diamond' }, { $set: { isActive: true } });
  const list = await createSkillPlansService({}).packages();
  assert.deepEqual(list.map((p) => [p.packageCode, p.price, p.skillCredit]), [['bronze', 2499, 500], ['silver', 4999, 1000], ['gold', 6999, 1500], ['platinum', 8999, 2000]]);
  assert.equal(await col.countDocuments({ pricingVersion: 3 }), 5);
  assert.deepEqual((await col.find({ isActive: true }).sort({ sortOrder: 1 }).toArray()).map((p) => [p.price, p.skillCredit, p.effectiveValue]),
    [[2499, 500, 1999], [4999, 1000, 3999], [6999, 1500, 5499], [8999, 2000, 6999]], 'stored in MongoDB');
});

test('packages: choose courses before paying; they open when the payment is approved (QR) or paid online', async () => {
  await call('/auth/v1/signup', { body: { email: 'neo@x.test', password: 'Passw0rd1', details: { fullName: 'Neo' } } });
  const neo = (await call('/auth/v1/login', { body: { email: 'neo@x.test', password: 'Passw0rd1' } })).token;
  const qr = (packageCode, courses, utr) => call('/api/packages/qr', { body: { packageCode, upiReference: utr, courses }, token: neo });

  assert.equal((await qr('bronze', [15, 12], '700000000001')).body.code, 'too_many_courses', 'Bronze opens one course');
  assert.equal((await qr('silver', [15, 11], '700000000002')).body.code, 'bad_course', 'a hidden course');
  assert.equal((await qr('silver', [15, 424242], '700000000003')).body.code, 'bad_course', 'a course that does not exist');
  assert.equal((await qr('silver', 'abc', '700000000004')).status, 400);
  assert.equal(await db.collection('upiQrPayments').countDocuments({ email: 'neo@x.test' }), 0, 'nothing saved when the choice is wrong');

  const p = await qr('silver', [15, 12, 15], '700000000005');
  assert.equal(p.status, 201);
  assert.deepEqual(p.body.subscription.chosenCourses, [15, 12], 'each course once');
  const q = await db.collection('upiQrPayments').findOne({ upiReference: '700000000005' });
  assert.deepEqual([q.amount, q.skillCredit, q.effectiveValue], [3999, 1000, 3999], 'the QR payment is for the effective value');
  assert.deepEqual([p.body.subscription.price, p.body.subscription.skillCredit, p.body.subscription.effectiveValue], [4999, 1000, 3999]);
  assert.equal((await call('/rest/v1/payment-requests/' + q._id, { method: 'PATCH', body: { status: 'approved' }, token: staff })).status, 200);
  const m = (await get('/api/packages/mine', neo)).body.active;
  assert.deepEqual([m.packageCode, m.coursesUnlocked], ['silver', [15, 12]]);
  const uid = (await db.collection('users').findOne({ email: 'neo@x.test' }))._id;
  assert.deepEqual((await db.collection('learnerEnrollments').find({ userId: uid }).sort({ courseNumber: 1 }).toArray()).map((e) => [e.courseNumber, e.paymentMethod]),
    [[12, 'Package · Silver'], [15, 'Package · Silver']]);
  assert.equal((await qr('gold', [15], '700000000006')).body.code, 'already_enrolled', 'a course the learner has');

  // paid online (CCAvenue answer → activate with the order's courses): a course bought meanwhile is skipped, the rest open
  await db.collection('learnerSubscriptions').updateMany({ userId: uid }, { $set: { status: 'expired' } });
  const s = await svc.skillPlans.activate({ userId: uid, email: 'neo@x.test', packageCode: 'gold', amountPaid: 6999, paymentMethod: 'CCAvenue · UPI', paymentReference: 'T10', orderNumber: 'INGY', courses: [15, 1, 6] });
  assert.deepEqual(s.coursesUnlocked, [1, 6]);
  assert.equal(await db.collection('learnerEnrollments').countDocuments({ userId: uid }), 4);
});

test('packages: CCAvenue order keeps the chosen courses; the paid answer starts the package and opens them', async () => {
  await call('/auth/v1/signup', { body: { email: 'cc@x.test', password: 'Passw0rd1', details: { fullName: 'Cc' } } });
  const uid = String((await db.collection('users').findOne({ email: 'cc@x.test' }))._id), ctx = { uid, email: 'cc@x.test' };
  const WK = 'W'.repeat(32), gate = { merchantId: '1', accessCode: 'AC', workingKey: WK, live: false, encryption: 'aes-256' };
  const pay = createPaymentService({ config: { ccavenue: gate, publicUrl: 'http://localhost:8787', siteUrl: 'https://site.test', coupons: {}, minFee: 1 }, skillPlans: svc.skillPlans });
  await assert.rejects(pay.createOrder(ctx, { packageCode: 'bronze', courses: [6, 1] }), (e) => e.status === 400);
  const o = await pay.createOrder(ctx, { packageCode: 'bronze', courses: [6] });
  assert.equal(o.amount, 1999, 'CCAvenue charges the effective value');
  const order = await db.collection('ccavenuePayments').findOne({ orderNumber: o.orderId });
  assert.deepEqual([order.packageCourses, order.amount, order.skillCredit, order.effectiveValue], [[6], 1999, 500, 1999]);
  const answer = encrypt(new URLSearchParams({ order_id: o.orderId, order_status: 'Success', amount: '1999.00', currency: 'INR', tracking_id: 'TR1', payment_mode: 'UPI' }).toString(), WK, 'aes-256');
  assert.match(await pay.handleResponse({ encResp: answer }), /payment-success/);
  const s = await db.collection('learnerSubscriptions').findOne({ email: 'cc@x.test' });
  assert.deepEqual([s.status, s.packageCode, s.coursesUnlocked, s.price, s.skillCredit, s.effectiveValue], ['active', 'bronze', [6], 2499, 500, 1999]);
  assert.ok(await db.collection('learnerEnrollments').findOne({ userId: s.userId, courseNumber: 6 }));
});

test('skill report: a course that is coming soon or hidden (stored as 1, as the seed does) is not recommended', async () => {
  await db.collection('courses').updateOne({ courseNumber: 15 }, { $set: { comingSoon: 1 } });
  await db.collection('courses').updateOne({ courseNumber: 12 }, { $set: { isHidden: 1 } });
  const r = (await get('/api/skills/latest', learner)).body.report;
  assert.ok(r.recommendedCourses.length > 0);
  assert.ok(r.recommendedCourses.every((c) => c.courseNumber !== 15 && c.courseNumber !== 12), JSON.stringify(r.recommendedCourses));
  await db.collection('courses').updateOne({ courseNumber: 15 }, { $unset: { comingSoon: '' } });
  await db.collection('courses').updateOne({ courseNumber: 12 }, { $unset: { isHidden: '' } });
});
