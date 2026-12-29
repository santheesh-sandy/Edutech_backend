// Skill assessment → report → yearly package (paid through CCAvenue) → courses opened with the package.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { ALL_MODELS } from '../src/models/index.js';
import { shown, AREAS, parseCode } from '../src/services/assessment-questions.js';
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
const PROFILE = { stage: 'College student', goal: 'Get my first job', hours: '5–8 hours', mirpInterest: 'Not interested' };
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
  assert.equal(q.body.profile.length, 4);
  assert.deepEqual(q.body.profile[3], { code: 'mirpInterest', text: 'Are you interested in doing the Manufacturing Industry Readiness Program (MIRP)?', options: ['Interested', 'Not interested'] });
  assert.doesNotMatch(JSON.stringify(q.body), /"right"/, 'the right answers stay on the server');
  // the right option is not always the first one shown
  assert.ok(AREAS.flatMap((a) => a.questions.map((_, i) => shown(a.area, i).right)).some((r) => r !== 0));

  const bad = (b) => call('/api/skills', { body: { personal: PERSONAL, ...b }, token: learner });
  assert.equal((await bad({ personal: { ...PERSONAL, phone: '12345' }, profile: PROFILE, areas: ['cyber'] })).status, 400, 'a real mobile number');
  assert.equal((await bad({ personal: { ...PERSONAL, qualification: 'Rocket science' }, profile: PROFILE, areas: ['cyber'] })).status, 400, 'qualification from the list');
  assert.equal((await bad({ profile: PROFILE, areas: [] })).status, 400, 'at least one area');
  assert.equal((await bad({ profile: PROFILE, areas: ['networking', 'cyber', 'iot', 'data'] })).status, 400, 'at most three');
  assert.equal((await bad({ profile: { ...PROFILE, goal: 'Be rich' }, areas: ['cyber'] })).status, 400, 'answers come from the list');
  assert.equal((await bad({ profile: { ...PROFILE, mirpInterest: undefined }, areas: ['cyber'] })).status, 400, 'the MIRP question is answered');
  assert.equal((await bad({ profile: { ...PROFILE, mirpInterest: 'Maybe' }, areas: ['cyber'] })).status, 400, 'MIRP: Interested or Not interested');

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
  assert.equal(saved.mirpInterest, 'Not interested');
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
  assert.equal(back.profile.mirpInterest, 'Not interested');
  // one time only
  const again = await call('/api/skills', { token: learner, body: { personal: PERSONAL, profile: PROFILE, areas: ['cyber'], selfRatings: { cyber: 3 }, answers: answersFor('cyber', 4) } });
  assert.equal(again.status, 409);
  assert.equal(await db.collection('skillAssessments').countDocuments({ email: 'kid@x.test' }), 1);
  assert.equal((await get('/api/skills/latest', other)).body.report, null, 'each learner sees only their own');
});

// CCAvenue without the network: the order the server makes, and CCAvenue's "Success" answer for it
const WK = 'W'.repeat(32), GATE = { merchantId: '1', accessCode: 'AC', workingKey: WK, live: false, encryption: 'aes-256' };
const payments = () => createPaymentService({ config: { ccavenue: GATE, publicUrl: 'http://localhost:8787', siteUrl: 'https://site.test', coupons: { INGAGE10: 10 }, minFee: 499 }, skillPlans: svc.skillPlans });
async function order(email, body) {
  const uid = String((await db.collection('users').findOne({ email }))._id);
  try { const o = await payments().createOrder({ uid, email }, body); return { status: 200, order: await db.collection('ccavenuePayments').findOne({ orderNumber: o.orderId }) }; } catch (e) { return { status: e.status, code: e.code, message: e.message }; }
}
const answerOf = (o, order_status = 'Success') => payments().handleResponse({ encResp: encrypt(new URLSearchParams({ order_id: o.orderNumber, order_status, amount: o.amount.toFixed(2), currency: 'INR', tracking_id: 'TR' + o.orderNumber.slice(-6), payment_mode: 'UPI' }).toString(), WK, 'aes-256') });
async function buy(email, body) {
  const r = await order(email, body);
  assert.equal(r.status, 200, r.message);
  await answerOf(r.order);
  return { order: r.order, sub: await db.collection('learnerSubscriptions').findOne({ orderNumber: r.order.orderNumber }) };
}

test('packages: paid online, a year starts at once (nobody approves); courses open up to the package limit', async () => {
  const list = (await get('/api/packages')).body.packages;
  assert.deepEqual(list.map((p) => [p.packageCode, p.price, p.skillCredit, p.effectiveValue, p.courseLimit]),
    [['bronze', 2499, 500, undefined, 1], ['silver', 4999, 1000, undefined, 3], ['gold', 6999, 1500, undefined, 5], ['platinum', 8999, 2000, undefined, 10]], 'no credit upfront');
  assert.equal(await db.collection('subscriptionPackages').countDocuments(), 5, 'Diamond is kept, not sold');
  assert.equal((await db.collection('subscriptionPackages').findOne({ packageCode: 'diamond' })).isActive, false);

  assert.equal((await order('kid@x.test', { packageCode: 'ruby' })).status, 400);
  const cancelled = await order('kid@x.test', { packageCode: 'bronze' });
  await answerOf(cancelled.order, 'Aborted');
  assert.equal(await db.collection('learnerSubscriptions').countDocuments({ email: 'kid@x.test' }), 0, 'a cancelled payment starts nothing');
  assert.equal((await call('/api/packages/unlock', { body: { courseNumber: 6 }, token: learner })).status, 403, 'no package yet');

  const b = await buy('kid@x.test', { packageCode: 'bronze', billing: { name: 'Kid' } });
  assert.deepEqual([b.order.courseTitle, b.order.amount, b.order.packageCode], ['Bronze package', 2499, 'bronze'], 'the first package is paid in full (no credit earned yet)');
  await answerOf(b.order);
  assert.equal(await db.collection('learnerSubscriptions').countDocuments({ email: 'kid@x.test' }), 1, 'the same answer twice starts one year');
  const m = (await get('/api/packages/mine', learner)).body;
  assert.equal(m.active.status, 'active');
  assert.equal(m.active.paymentMethod, 'CCAvenue · UPI');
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
  assert.deepEqual([en.paymentMethod, en.amountPaid, en.listPrice, en.packageCode, en.packageName], ['Package · Bronze', 2499, 2499, 'bronze', 'Bronze'], 'the package\'s own invoice, never ₹0');
  // the course stays when the learner's browser saves progress; a course nobody paid for is not added
  const put = await call('/rest/v1/learning-progress', { method: 'PUT', body: { enrollments: [{ courseNumber: 6, completedLessons: ['m1s1'] }, { courseNumber: 1 }] }, token: learner });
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
  assert.equal((await call('/api/packages/qr', { body: { packageCode: 'bronze', upiReference: '111122223333' }, token: learner })).status, 404, 'Scan QR is gone');
});

test('packages: a database with the old prices (no pricing version) gets the new prices and skill credit once', async () => {
  const { createSkillPlansService } = await import('../src/services/skill-plans.service.js');
  const col = db.collection('subscriptionPackages');
  await col.updateMany({}, { $unset: { pricingVersion: '', skillCredit: '' } });
  await col.updateOne({ packageCode: 'bronze' }, { $set: { price: 499 } });
  await col.updateOne({ packageCode: 'diamond' }, { $set: { isActive: true } });
  const list = await createSkillPlansService({}).packages();
  assert.deepEqual(list.map((p) => [p.packageCode, p.price, p.skillCredit]), [['bronze', 2499, 500], ['silver', 4999, 1000], ['gold', 6999, 1500], ['platinum', 8999, 2000]]);
  assert.equal(await col.countDocuments({ pricingVersion: 4 }), 5);
  assert.deepEqual((await col.find({ isActive: true }).sort({ sortOrder: 1 }).toArray()).map((p) => [p.price, p.skillCredit, p.effectiveValue]),
    [[2499, 500, undefined], [4999, 1000, undefined], [6999, 1500, undefined], [8999, 2000, undefined]], 'stored in MongoDB, the old effective value removed');
});

test('packages: choose courses before paying; they open when it is paid', async () => {
  await call('/auth/v1/signup', { body: { email: 'neo@x.test', password: 'Passw0rd1', details: { fullName: 'Neo' } } });
  const neo = (await call('/auth/v1/login', { body: { email: 'neo@x.test', password: 'Passw0rd1' } })).token;
  const ask = (packageCode, courses) => order('neo@x.test', { packageCode, courses });
  assert.equal((await ask('bronze', [15, 12])).code, 'too_many_courses', 'Bronze opens one course');
  assert.equal((await ask('silver', [15, 11])).code, 'bad_course', 'a hidden course');
  assert.equal((await ask('silver', [15, 424242])).code, 'bad_course', 'a course that does not exist');
  assert.equal((await ask('silver', 'abc')).status, 400);
  assert.equal(await db.collection('ccavenuePayments').countDocuments({ email: 'neo@x.test' }), 0, 'nothing saved when the choice is wrong');

  const p = await buy('neo@x.test', { packageCode: 'silver', courses: [15, 12, 15] });
  assert.deepEqual(p.order.packageCourses, [15, 12], 'each course once');
  assert.deepEqual([p.order.amount, p.order.listPrice, p.order.creditApplied], [4999, 4999, 0], 'full price: no package bought yet');
  assert.deepEqual([p.sub.price, p.sub.amountPaid, p.sub.creditApplied, p.sub.skillCredit], [4999, 4999, 0, 1000]);
  const m = (await get('/api/packages/mine', neo)).body.active;
  assert.deepEqual([m.packageCode, m.coursesUnlocked], ['silver', [15, 12]]);
  const uid = (await db.collection('users').findOne({ email: 'neo@x.test' }))._id;
  assert.deepEqual((await db.collection('learnerEnrollments').find({ userId: uid }).sort({ courseNumber: 1 }).toArray()).map((e) => [e.courseNumber, e.paymentMethod]),
    [[12, 'Package · Silver'], [15, 'Package · Silver']]);
  assert.equal((await ask('gold', [15])).code, 'already_enrolled', 'a course the learner has');

  // paid online (CCAvenue answer → activate with the order's courses): a course bought meanwhile is skipped, the rest open
  await db.collection('learnerSubscriptions').updateMany({ userId: uid }, { $set: { status: 'expired' } });
  const s = await svc.skillPlans.activate({ userId: uid, email: 'neo@x.test', packageCode: 'gold', amountPaid: 6999, paymentMethod: 'CCAvenue · UPI', paymentReference: 'T10', orderNumber: 'INGY', courses: [15, 1, 6] });
  assert.deepEqual(s.coursesUnlocked, [1, 6]);
  assert.equal(await db.collection('learnerEnrollments').countDocuments({ userId: uid }), 4);
});

test('packages: CCAvenue order keeps the chosen courses; the paid answer starts the package and opens them', async () => {
  await call('/auth/v1/signup', { body: { email: 'cc@x.test', password: 'Passw0rd1', details: { fullName: 'Cc' } } });
  const uid = String((await db.collection('users').findOne({ email: 'cc@x.test' }))._id), ctx = { uid, email: 'cc@x.test' }, gate = GATE;
  const pay = createPaymentService({ config: { ccavenue: gate, publicUrl: 'http://localhost:8787', siteUrl: 'https://site.test', coupons: {}, minFee: 1 }, skillPlans: svc.skillPlans });
  await assert.rejects(pay.createOrder(ctx, { packageCode: 'bronze', courses: [6, 1] }), (e) => e.status === 400);
  const o = await pay.createOrder(ctx, { packageCode: 'bronze', courses: [6] });
  assert.equal(o.amount, 2499, 'CCAvenue charges the full price (no credit earned)');
  const saved = await db.collection('ccavenuePayments').findOne({ orderNumber: o.orderId });
  assert.deepEqual([saved.packageCourses, saved.amount, saved.creditApplied], [[6], 2499, 0]);
  const answer = encrypt(new URLSearchParams({ order_id: o.orderId, order_status: 'Success', amount: '2499.00', currency: 'INR', tracking_id: 'TR1', payment_mode: 'UPI' }).toString(), WK, 'aes-256');
  assert.match(await pay.handleResponse({ encResp: answer }), /payment-success/);
  const s = await db.collection('learnerSubscriptions').findOne({ email: 'cc@x.test' });
  assert.deepEqual([s.status, s.packageCode, s.coursesUnlocked, s.price, s.amountPaid, s.skillCredit, s.creditApplied], ['active', 'bronze', [6], 2499, 2499, 500, 0]);
  // the course it opened shows the same invoice, with the amount paid
  const pe = await db.collection('learnerEnrollments').findOne({ orderNumber: o.orderId, courseNumber: 6 });
  assert.deepEqual([pe.amountPaid, pe.listPrice, pe.invoiceNumber, pe.transactionId], [2499, 2499, s.invoiceNumber, 'TR1']);
  assert.ok(await db.collection('learnerEnrollments').findOne({ userId: s.userId, courseNumber: 6 }));

  // Bronze bought (paid) → ₹500 off Silver at once, no need to complete it; paid online: the credit is used once
  assert.equal(s.creditEarned, 500, 'earned when the payment is confirmed');
  const m = await svc.skillPlans.mine(ctx);
  assert.deepEqual(m.credit, { amount: 500, fromPackage: 'Bronze' });
  assert.deepEqual(m.packages.find((p) => p.packageCode === 'silver').pay, { amount: 4499, creditApplied: 500, creditFrom: 'Bronze' });
  assert.deepEqual(m.packages.find((p) => p.packageCode === 'bronze').pay, { amount: 2499, creditApplied: 0, creditFrom: null }, 'not on a renewal of the same package');
  const o2 = await pay.createOrder(ctx, { packageCode: 'silver', courses: [1] });
  assert.equal(o2.amount, 4499, 'Silver − ₹500 Bronze credit');
  const ans2 = encrypt(new URLSearchParams({ order_id: o2.orderId, order_status: 'Success', amount: '4499.00', currency: 'INR', tracking_id: 'TR2', payment_mode: 'UPI' }).toString(), WK, 'aes-256');
  await pay.handleResponse({ encResp: ans2 });
  const s2 = await db.collection('learnerSubscriptions').findOne({ email: 'cc@x.test', packageCode: 'silver' });
  assert.deepEqual([s2.price, s2.amountPaid, s2.creditApplied, String(s2.creditFrom)], [4999, 4499, 500, String(s._id)]);
  assert.equal(String((await db.collection('learnerSubscriptions').findOne({ _id: s._id })).creditRedeemedBy), String(s2._id), 'Bronze credit used by Silver');
  const after = await svc.skillPlans.mine(ctx);
  assert.deepEqual(after.credit, { amount: 1000, fromPackage: 'Silver' }, 'the Bronze credit is used once; Silver now gives its own ₹1,000');
  assert.equal(after.packages.find((p) => p.packageCode === 'gold').pay.amount, 5999, 'Gold − ₹1,000');
});

test('package credit: earned when a package is paid, not before; used once, for an upgrade only', async () => {
  await call('/auth/v1/signup', { body: { email: 'cr@x.test', password: 'Passw0rd1', details: { fullName: 'Cr' } } });
  const tok = (await call('/auth/v1/login', { body: { email: 'cr@x.test', password: 'Passw0rd1' } })).token;
  const pays = async () => Object.fromEntries((await get('/api/packages/mine', tok)).body.packages.map((p) => [p.packageCode, p.pay.amount]));
  assert.deepEqual(await pays(), { bronze: 2499, silver: 4999, gold: 6999, platinum: 8999 }, 'nothing bought: full prices');

  const o = await order('cr@x.test', { packageCode: 'bronze', courses: [15] });
  assert.equal((await pays()).silver, 4999, 'Bronze not paid yet: no credit');
  await answerOf(o.order);
  const br = () => db.collection('learnerSubscriptions').findOne({ orderNumber: o.order.orderNumber });
  assert.deepEqual(await pays(), { bronze: 2499, silver: 4499, gold: 6499, platinum: 8499 }, 'Bronze paid: ₹500 off the higher packages, not Bronze itself');
  const m = (await get('/api/packages/mine', tok)).body;
  assert.equal(m.active.creditAvailable, true);
  assert.deepEqual(m.credit, { amount: 500, fromPackage: 'Bronze' });

  // a failed payment for Silver leaves the credit; a paid one uses it, and Silver gives its own ₹1,000
  const bad = await order('cr@x.test', { packageCode: 'silver' });
  await answerOf(bad.order, 'Failure');
  assert.equal((await get('/api/packages/mine', tok)).body.credit.amount, 500, 'failed: the credit is still there');
  const sv = (await buy('cr@x.test', { packageCode: 'silver' })).sub;
  assert.deepEqual([sv.status, sv.price, sv.amountPaid, sv.creditApplied, sv.creditEarned], ['active', 4999, 4499, 500, 1000]);
  assert.equal(String((await br()).creditRedeemedBy), String(sv._id), 'the Bronze credit went to Silver');
  assert.deepEqual(await pays(), { bronze: 2499, silver: 4999, gold: 5999, platinum: 7999 }, 'Silver paid: ₹1,000 off Gold and Platinum only, never Silver → Bronze');

  // Platinum (the top): its ₹2,000 comes off Platinum bought again, not off a lower package
  const pt = (await buy('cr@x.test', { packageCode: 'platinum' })).sub;
  assert.deepEqual([pt.amountPaid, pt.creditApplied], [7999, 1000]);
  assert.deepEqual(await pays(), { bronze: 2499, silver: 4999, gold: 6999, platinum: 6999 }, 'Platinum paid: ₹2,000 off Platinum again only');
  assert.deepEqual((await get('/api/packages/mine', tok)).body.credit, { amount: 2000, fromPackage: 'Platinum' });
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

// the adaptive assessment: career role, interests, work style → technical questions one at a time (harder after a right
// answer, easier after a wrong one) → skill-gap report, courses and package
const ABOUT = { profile: { ...PROFILE, mirpInterest: 'Interested' }, careerRole: 'network-engineer', interests: ['cyber', 'data'],
  workStyle: { learningStyle: 'Hands-on labs and projects', teamStyle: 'In a small team', motivation: 'Solving hard problems' } };
const rightOf = (code) => { const q = parseCode(code); return shown(q.area, q.i).right; };
async function newLearner(email) {
  await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1', details: { fullName: 'A' } } });
  return (await call('/auth/v1/login', { body: { email, password: 'Passw0rd1' } })).token;
}

test('adaptive assessment: role areas, harder after right answers, easier after wrong ones, skill-gap report', async () => {
  const t = await newLearner('ada@x.test');
  const q = await get('/api/skills/questions', t);
  assert.ok(q.body.roles.some((r) => r.role === 'network-engineer') && q.body.workStyle.length === 3);
  assert.doesNotMatch(JSON.stringify(q.body), /"right"/);
  const start = (b) => call('/api/skills/start', { token: t, body: { personal: PERSONAL, ...ABOUT, selfRatings: { networking: 3, cyber: 1 }, ...b } });
  assert.equal((await start({ careerRole: 'astronaut' })).status, 400, 'a role from the list');
  assert.equal((await start({ interests: [] })).status, 400, 'at least one interest');
  assert.equal((await start({ workStyle: { ...ABOUT.workStyle, teamStyle: 'Never' } })).status, 400, 'work style from the list');
  assert.equal((await call('/api/skills/start', { body: { personal: PERSONAL, ...ABOUT } })).status, 401);

  let r = await start({});
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.areas, ['networking', 'cyber'], 'the role decides the areas');
  assert.equal(r.body.total, 12);
  assert.doesNotMatch(JSON.stringify(r.body), /"right"/, 'no answers in the browser');
  assert.equal(r.body.question.area, 'networking');
  assert.equal(r.body.question.difficulty, 'medium', 'self-rating 3 starts at medium');
  assert.equal(r.body.question.options.length, 4);
  const id = r.body.attemptId;
  const ans = (code, chosen) => call('/api/skills/answer', { token: t, body: { attemptId: id, questionCode: code, chosen } });
  assert.equal((await call('/api/skills', { token: t, body: { attemptId: id } })).status, 400, 'not finished yet');
  assert.equal((await ans(r.body.question.code, 9)).status, 400, 'an option that exists');
  assert.equal((await call('/api/skills/answer', { token: other, body: { attemptId: id, questionCode: r.body.question.code, chosen: 0 } })).status, 404, 'only the learner\'s own attempt');

  const seen = [];
  let cur = r.body;
  while (!cur.done) {
    const qq = cur.question; seen.push([qq.area, qq.difficulty]);
    const right = rightOf(qq.code), chosen = qq.area === 'networking' ? right : (right + 1) % 4;
    const nx = await ans(qq.code, chosen);
    assert.equal(nx.status, 200);
    // a double click: the same answer again changes nothing
    const again = await ans(qq.code, chosen);
    assert.equal(again.body.answered, nx.body.answered);
    cur = nx.body;
  }
  assert.equal(new Set(seen.map((x) => x.join())).size > 1, true);
  assert.deepEqual(seen.filter((x) => x[0] === 'networking').map((x) => x[1]), ['medium', 'hard', 'hard', 'hard', 'hard', 'medium'], 'right → harder (the bank has 4 hard ones, then the nearest)');
  assert.deepEqual(seen.filter((x) => x[0] === 'cyber').map((x) => x[1]), ['easy', 'easy', 'easy', 'easy', 'medium', 'medium'], 'wrong → stays easy (4 easy ones, then the nearest)');

  const fin = await call('/api/skills', { token: t, body: { attemptId: id } });
  assert.equal(fin.status, 201);
  const R = fin.body;
  assert.equal(R.method, 'adaptive');
  assert.equal(R.careerRole.role, 'network-engineer');
  const net = R.scores.find((x) => x.area === 'networking'), cy = R.scores.find((x) => x.area === 'cyber');
  assert.deepEqual([net.correct, net.total, net.knowledgePercent, net.targetPercent, net.gapPercent, net.difficultyReached], [6, 6, 89, 75, 0, 'hard'], '(2+3+3+3+3+2)/18');
  assert.deepEqual([cy.correct, cy.knowledgePercent, cy.percent, cy.gapPercent, cy.level], [0, 0, 0, 70, 'Beginner']);
  assert.ok(cy.missedTopics.length > 0);
  assert.deepEqual(R.gaps.map((x) => x.area), ['cyber']);
  assert.deepEqual(R.strengths.map((x) => x.area), ['networking']);
  assert.equal(R.roleReadiness, 50);
  assert.equal(R.recommendedPackage, 'platinum', 'first job → placement');
  assert.match(R.packageReasons[0], /Placement/);
  assert.equal(R.suggestedPackage.features.length, 10);
  assert.equal(R.recommendedCourses[0].courseNumber, 6, 'the biggest gap first');
  assert.match(R.recommendedCourses[0].reason, /Closes your Cyber security gap/);
  assert.ok(R.tips.length === 2);

  const saved = await db.collection('skillAssessments').findOne({ email: 'ada@x.test' });
  const flat = (d) => Object.entries(d).every(([, v]) => v === null || typeof v !== 'object' || v instanceof Date || v._bsontype === 'ObjectId' || (Array.isArray(v) && v.every((x) => typeof x !== 'object')));
  assert.ok(flat(saved));
  assert.equal((await db.collection('skillAssessmentAnswers').countDocuments({ assessmentId: saved._id })), 12);
  assert.ok((await db.collection('skillAssessmentScores').find({ assessmentId: saved._id }).toArray()).every(flat));
  assert.equal((await db.collection('skillAssessmentAttempts').findOne({ _id: saved.attemptId })).status, 'done');
  const back = (await get('/api/skills/latest', t)).body.report;
  assert.deepEqual(back.scores, R.scores);
  assert.deepEqual(back.recommendedCourses, R.recommendedCourses);
  assert.equal(back.suggestedPackage.packageCode, 'platinum');
  assert.equal((await start({})).status, 409, 'one time only');
  assert.equal((await call('/api/skills', { token: t, body: { attemptId: id } })).status, 409);
  const adm = (await get('/api/admin/skills-packages', staff)).body.assessments.find((a) => a.email === 'ada@x.test');
  assert.equal(adm.careerRole.role, 'network-engineer');
  // the MIRP answer: on the open attempt, on the saved assessment and in Admin → Skill scores
  assert.equal((await db.collection('skillAssessmentAttempts').findOne({ _id: saved.attemptId })).mirpInterest, 'Interested');
  assert.equal(saved.mirpInterest, 'Interested');
  assert.equal(adm.profile.mirpInterest, 'Interested');
  assert.equal(back.profile.mirpInterest, 'Interested');
});

test('adaptive assessment: "not sure yet" uses the interests; one area gets 8 questions; starting again replaces an open attempt', async () => {
  const t = await newLearner('explorer@x.test');
  const body = { personal: PERSONAL, ...ABOUT, careerRole: 'explore', interests: ['marketing'], profile: { ...PROFILE, goal: 'Learn for a project or business' }, selfRatings: { marketing: 5 } };
  const a = await call('/api/skills/start', { token: t, body });
  assert.deepEqual([a.body.areas, a.body.total, a.body.question.difficulty], [['marketing'], 8, 'hard']);
  const b = await call('/api/skills/start', { token: t, body });
  assert.equal(await db.collection('skillAssessmentAttempts').countDocuments({ email: 'explorer@x.test', status: 'open' }), 1);
  assert.equal((await call('/api/skills/answer', { token: t, body: { attemptId: a.body.attemptId, questionCode: a.body.question.code, chosen: 0 } })).status, 404, 'the old attempt is gone');
  let cur = b.body;
  while (!cur.done) cur = (await call('/api/skills/answer', { token: t, body: { attemptId: cur.attemptId, questionCode: cur.question.code, chosen: rightOf(cur.question.code) } })).body;
  const R = (await call('/api/skills', { token: t, body: { attemptId: b.body.attemptId } })).body;
  assert.equal(R.careerRole.role, 'explore');
  assert.equal(R.overallLevel, 'Advanced');
  assert.equal(R.recommendedPackage, 'silver', 'a project goal, but strong scores → one stage up');
});

test('skill report: an area whose first courses are coming soon still gets the next courses on sale', async () => {
  await db.collection('courses').insertMany([
    { courseNumber: 10, title: 'IoT Basics', courseType: 'portal', fee: 2999, comingSoon: 1 },
    { courseNumber: 16, title: 'Embedded C', courseType: 'portal', fee: 3999 },
    { courseNumber: 23, title: 'Smart Devices', courseType: 'portal', fee: 3999 },
  ]);
  const t = await newLearner('iot@x.test');
  const body = { personal: PERSONAL, ...ABOUT, careerRole: 'explore', interests: ['iot'], selfRatings: { iot: 1 } };
  let cur = (await call('/api/skills/start', { token: t, body })).body;
  while (!cur.done) cur = (await call('/api/skills/answer', { token: t, body: { attemptId: cur.attemptId, questionCode: cur.question.code, chosen: (rightOf(cur.question.code) + 1) % 4 } })).body;
  const R = (await call('/api/skills', { token: t, body: { attemptId: cur.attemptId } })).body;
  assert.equal(R.scores[0].level, 'Beginner');
  assert.deepEqual(R.recommendedCourses.map((c) => c.courseNumber), [16, 23], 'a beginner gets two courses on sale, not none');
});

test('packages: MIRP opens only with Silver, Gold or Platinum (packageCodes), never with Bronze', async () => {
  await db.collection('courses').insertOne({ courseNumber: 27, title: 'Manufacturing Industry Readiness Program (MIRP)', courseType: 'portal', fee: 4999, packageCodes: ['silver', 'gold', 'platinum'], noCapstones: 1 });
  await call('/auth/v1/signup', { body: { email: 'mira@x.test', password: 'Passw0rd1', details: { fullName: 'Mira' } } });
  const ask = (packageCode, courses) => order('mira@x.test', { packageCode, courses });
  const no = await ask('bronze', [27]);
  assert.deepEqual([no.status, no.code], [400, 'course_not_in_package']);
  assert.match(no.message, /MIRP\) can be opened only with the Silver, Gold or Platinum package/);
  assert.equal(await db.collection('ccavenuePayments').countDocuments({ email: 'mira@x.test' }), 0, 'nothing saved');
  const ok = await ask('gold', [27, 6]);
  assert.equal(ok.status, 200, ok.message);
  assert.deepEqual(ok.order.packageCourses, [27, 6]);
});

test('Fee Payment coupon: packages and courses take it; the code and discount are saved', async () => {
  await db.collection('discountCoupons').insertMany([
    { couponCode: 'PKG300', discountAmount: 300, isActive: true },
    { couponCode: 'ONLY27', discountAmount: 900, isActive: true, courseNumbers: [27] },
  ]);
  await newLearner('cp@x.test');
  const ask = (couponCode) => order('cp@x.test', { packageCode: 'silver', courses: [15], couponCode });
  assert.equal((await ask('NOPE')).code, 'invalid_coupon');
  const only = await ask('only27');
  assert.deepEqual([only.status, only.message], [400, 'This coupon code is not valid for this package.']);
  assert.equal(await db.collection('ccavenuePayments').countDocuments({ email: 'cp@x.test' }), 0, 'nothing saved with a wrong code');
  const ok = await buy('cp@x.test', { packageCode: 'silver', courses: [15], couponCode: 'pkg300' });
  assert.deepEqual([ok.order.amount, ok.order.listPrice, ok.order.couponCode, ok.order.couponDiscount], [4699, 4999, 'PKG300', 300]);
  assert.deepEqual([ok.sub.amountPaid, ok.sub.couponCode, ok.sub.couponDiscount], [4699, 'PKG300', 300]);

  // MIRP December launch: a fixed price of ₹2,500 for the Silver package (typed with spaces too), refused for Gold
  await db.collection('discountCoupons').insertOne({ couponCode: 'MIRPDECEMBERLAUNCH', discountAmount: 0, fixedPrice: 2500, courseNumbers: [27], packageCodes: ['silver'], isActive: true });
  await newLearner('mp@x.test');
  const gold = await order('mp@x.test', { packageCode: 'gold', courses: [15], couponCode: 'MIRPDECEMBERLAUNCH' });
  assert.deepEqual([gold.status, gold.message], [400, 'This coupon code is not valid for this package.']);
  const silver = await order('mp@x.test', { packageCode: 'silver', courses: [15], couponCode: 'MIRP December Launch' });
  assert.deepEqual([silver.order.amount, silver.order.listPrice, silver.order.couponCode, silver.order.couponDiscount], [2500, 4999, 'MIRPDECEMBERLAUNCH', 2499]);

  // the check the form makes before paying: % codes too, and a course-only code is refused for a package
  const pct = await get('/api/website/coupons/ingage10');
  assert.deepEqual([pct.body.data.couponCode, pct.body.data.percentOff], ['INGAGE10', 10]);
  assert.equal((await get('/api/website/coupons/ONLY27?for=package')).body.message, 'This coupon code is not valid for this package.');
  assert.equal((await get('/api/website/coupons/PKG300?for=package')).body.data.discountAmount, 300);

  // online (CCAvenue): a package with a % code, and a course registration with ₹ off; the paid answer keeps the code
  await call('/auth/v1/signup', { body: { email: 'cq@x.test', password: 'Passw0rd1', details: { fullName: 'Cq' } } });
  const uid = String((await db.collection('users').findOne({ email: 'cq@x.test' }))._id), ctx = { uid, email: 'cq@x.test' }, gate = GATE;
  const pay = createPaymentService({ config: { ccavenue: gate, publicUrl: 'http://localhost:8787', siteUrl: 'https://site.test', coupons: { INGAGE10: 10 }, minFee: 499 }, skillPlans: svc.skillPlans });
  const o = await pay.createOrder(ctx, { packageCode: 'silver', courses: [12], couponCode: 'ingage10' });
  assert.equal(o.amount, 4499, '₹4,999 − 10%');
  const saved = await db.collection('ccavenuePayments').findOne({ orderNumber: o.orderId });
  assert.deepEqual([saved.amount, saved.listPrice, saved.couponCode, saved.couponDiscount], [4499, 4999, 'INGAGE10', 500]);
  const answer = encrypt(new URLSearchParams({ order_id: o.orderId, order_status: 'Success', amount: '4499.00', currency: 'INR', tracking_id: 'TRC', payment_mode: 'UPI' }).toString(), WK, 'aes-256');
  await pay.handleResponse({ encResp: answer });
  const s = await db.collection('learnerSubscriptions').findOne({ email: 'cq@x.test' });
  assert.deepEqual([s.status, s.amountPaid, s.couponCode, s.couponDiscount], ['active', 4499, 'INGAGE10', 500]);

  const reg = { name: 'Cq', email: 'cq@x.test', phone: '+91 98765 43210', college: 'Anna University', course: 'Network Essentials' };
  await assert.rejects(pay.createOrder(ctx, { registration: { ...reg, coupon: 'ONLY27' } }), (e) => e.status === 400 && /not valid for this course/.test(e.message));
  await assert.rejects(pay.createOrder(ctx, { registration: { ...reg, coupon: 'NOPE' } }), (e) => e.status === 400);
  const r = await pay.createOrder(ctx, { registration: { ...reg, coupon: 'pkg300' } });
  assert.equal(r.amount, 2699, 'Network Essentials ₹2,999 − ₹300');
  const ro = await db.collection('ccavenuePayments').findOne({ orderNumber: r.orderId });
  assert.deepEqual([ro.amount, ro.listPrice, ro.couponCode, ro.registrationCoupon, ro.registrationDiscount], [2699, 2999, 'PKG300', 'PKG300', 300]);
  assert.equal((await pay.createOrder(ctx, { registration: reg })).amount, 2999, 'no code: the course fee');
});

test('MIRP interested: 4 MIRP questions finish the assessment (no technical round) and suggest Silver with the MIRP course only', async () => {
  await db.collection('courses').updateOne({ courseNumber: 27 }, { $setOnInsert: { courseNumber: 27, title: 'Manufacturing Industry Readiness Program (MIRP)', courseType: 'portal', fee: 4999, packageCodes: ['silver', 'gold', 'platinum'], noCapstones: 1 } }, { upsert: true });
  await call('/auth/v1/signup', { body: { email: 'mirp@x.test', password: 'Passw0rd1', details: { fullName: 'M' } } });
  const tok = (await call('/auth/v1/login', { body: { email: 'mirp@x.test', password: 'Passw0rd1' } })).token;
  const q = await get('/api/skills/questions', tok);
  assert.deepEqual(q.body.mirp.map((x) => [x.code, x.options.length]), [['mirpExperience', 3], ['mirpRole', 4], ['mirpPractical', 3], ['mirpStart', 3]]);
  const MIRP = { mirpExperience: 'Only an internship or plant visit', mirpRole: 'Quality and inspection', mirpPractical: 'Yes, but I need travel and stay details', mirpStart: 'Within a month' };
  const send = (b) => call('/api/skills', { token: tok, body: { personal: PERSONAL, profile: { ...PROFILE, mirpInterest: 'Interested' }, mirp: MIRP, ...b } });
  assert.equal((await send({ mirp: { ...MIRP, mirpRole: 'Pilot' } })).status, 400, 'answers come from the list');
  assert.equal((await send({ mirp: { ...MIRP, mirpStart: undefined } })).status, 400, 'every MIRP question is answered');
  assert.equal((await send({ profile: PROFILE })).status, 400, 'only for learners interested in MIRP');
  assert.equal(await db.collection('skillAssessments').countDocuments({ email: 'mirp@x.test' }), 0);

  const r = await send({});
  assert.equal(r.status, 201);
  assert.equal(r.body.method, 'mirp');
  assert.deepEqual(r.body.scores, []);
  assert.deepEqual(r.body.recommendedCourses.map((c) => c.courseNumber), [27], 'the MIRP course only');
  assert.equal(r.body.recommendedPackage, 'silver');
  assert.equal(r.body.suggestedPackage.packageCode, 'silver');
  assert.ok(r.body.packageReasons.length >= 2);
  assert.deepEqual(r.body.mirp.map((x) => x.answer), Object.values(MIRP));
  const saved = await db.collection('skillAssessments').findOne({ email: 'mirp@x.test' });
  assert.deepEqual([saved.method, saved.mirpInterest, saved.mirpExperience, saved.mirpRole, saved.mirpPractical, saved.mirpStart, saved.recommendedPackage],
    ['mirp', 'Interested', ...Object.values(MIRP), 'silver']);
  assert.deepEqual([saved.fullName, saved.phone, saved.goal], [PERSONAL.fullName, '9876543210', PROFILE.goal]);
  assert.deepEqual(saved.recommendedCourseNumbers, [27]);
  assert.equal(await db.collection('skillAssessmentScores').countDocuments({ assessmentId: saved._id }), 0, 'no technical round');
  const back = (await get('/api/skills/latest', tok)).body.report;
  assert.deepEqual([back.method, back.recommendedCourses.map((c) => c.courseNumber), back.suggestedPackage.packageCode, back.mirp[1].answer], ['mirp', [27], 'silver', 'Quality and inspection']);
  assert.equal((await send({})).status, 409, 'taken once');
  const adm = (await get('/api/admin/skills-packages', staff)).body.assessments.find((a) => a.email === 'mirp@x.test');
  assert.deepEqual([adm.method, adm.profile.mirpInterest, adm.mirp[3].answer], ['mirp', 'Interested', 'Within a month']);
});

test('MIRP: an assessment saved before the MIRP course was on sale shows it once it is', async () => {
  await call('/auth/v1/signup', { body: { email: 'mirp2@x.test', password: 'Passw0rd1', details: { fullName: 'M' } } });
  const tok = (await call('/auth/v1/login', { body: { email: 'mirp2@x.test', password: 'Passw0rd1' } })).token;
  await db.collection('courses').updateOne({ courseNumber: 27 }, { $set: { isHidden: true } });
  const MIRP = { mirpExperience: 'Yes, I have worked in one', mirpRole: 'Maintenance', mirpPractical: 'Yes, I can attend', mirpStart: 'Right away' };
  const r = await call('/api/skills', { token: tok, body: { personal: PERSONAL, profile: { ...PROFILE, mirpInterest: 'Interested' }, mirp: MIRP } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.recommendedCourses, [], 'not on sale: not shown');
  assert.deepEqual((await db.collection('skillAssessments').findOne({ email: 'mirp2@x.test' })).recommendedCourseNumbers, [27], 'saved anyway');
  // an older record with no course saved still gets it
  await db.collection('skillAssessments').updateOne({ email: 'mirp2@x.test' }, { $set: { recommendedCourseNumbers: [] } });
  await db.collection('courses').updateOne({ courseNumber: 27 }, { $unset: { isHidden: '' } });
  const back = (await get('/api/skills/latest', tok)).body.report;
  assert.deepEqual(back.recommendedCourses.map((c) => c.courseNumber), [27]);
});

test('Admin → Packages: staff see every package, edit it and hide or show it; learners who bought it keep it', async () => {
  const patch = (code, body, token = staff) => call('/api/admin/packages/' + code, { method: 'PATCH', body, token });
  assert.equal((await get('/api/admin/packages')).status, 401);
  assert.equal((await get('/api/admin/packages', learner)).status, 403);
  assert.equal((await patch('silver', { price: 1 }, learner)).status, 403, 'learners cannot change prices');
  const list = (await get('/api/admin/packages', staff)).body.packages;
  assert.deepEqual(list.map((p) => [p.packageCode, p.isActive]), [['bronze', true], ['silver', true], ['gold', true], ['platinum', true], ['diamond', false]]);
  assert.ok(list[0].sold >= 1, 'how many were bought');
  const before = await db.collection('subscriptionPackages').findOne({ packageCode: 'silver' });

  for (const bad of [{}, { price: 0 }, { price: '4999' }, { price: 10.5 }, { name: ' ' }, { courseLimit: 0 }, { color: 'red' }, { isActive: 'no' }, { skillCredit: 9999 }, { features: 'x' }]) {
    assert.equal((await patch('silver', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await patch('ruby', { price: 10 })).status, 404);
  const r = await patch('Silver', { name: 'Silver Plus', price: 5499, skillCredit: 1100, courseLimit: 4, color: '#112233', stage: 'Build', note: '', features: [['Projects', '3 Projects'], ['Employer: connect', ''], ['', 'x']] });
  assert.equal(r.status, 200);
  const pub = (await get('/api/packages')).body.packages.find((p) => p.packageCode === 'silver');
  assert.deepEqual([pub.name, pub.price, pub.skillCredit, pub.courseLimit, pub.color, pub.stage, pub.note, pub.features],
    ['Silver Plus', 5499, 1100, 4, '#112233', 'Build', null, [['Projects', '3 Projects'], ['Employer connect', null]]]);
  const doc = await db.collection('subscriptionPackages').findOne({ packageCode: 'silver' });
  assert.deepEqual(doc.includes, ['Projects: 3 Projects', 'Employer connect: '], 'flat in MongoDB');
  assert.ok(doc.updatedBy);
  assert.equal((await order('kid@x.test', { packageCode: 'silver' })).order.listPrice, 5499, 'the payment uses the new price');

  // hidden: not listed, not sold, still running for those who bought it
  const mineBefore = (await get('/api/packages/mine', learner)).body;
  assert.equal((await patch('bronze', { isActive: false })).status, 200);
  assert.ok(!(await get('/api/packages')).body.packages.some((p) => p.packageCode === 'bronze'));
  assert.equal((await order('kid@x.test', { packageCode: 'bronze' })).status, 400);
  const mineAfter = (await get('/api/packages/mine', learner)).body;
  assert.deepEqual(mineAfter.subscriptions, mineBefore.subscriptions);
  assert.deepEqual(mineAfter.credit, mineBefore.credit, 'the credit they earned still counts');
  for (const k of ['silver', 'gold']) assert.equal((await patch(k, { isActive: false })).status, 200);
  assert.equal((await patch('platinum', { isActive: false })).status, 400, 'one package stays visible');
  // a later price list in the code does not replace what Admin saved
  for (const k of ['bronze', 'silver', 'gold']) assert.equal((await patch(k, { isActive: true })).status, 200);
  await db.collection('subscriptionPackages').updateOne({ packageCode: 'silver' }, { $set: { pricingVersion: 1 } });
  const again = createApp({ config: readConfig({ JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: ORIGIN }), mailer: null, log: () => {} }).services.skillPlans;
  assert.equal((await again.packages()).find((p) => p.packageCode === 'silver').price, 5499);
  const keep = { name: before.name, price: before.price, skillCredit: before.skillCredit, courseLimit: before.courseLimit, color: before.color, pricingVersion: before.pricingVersion };
  await db.collection('subscriptionPackages').updateOne({ packageCode: 'silver' }, { $set: keep, $unset: { stage: '', note: '', includes: '', updatedBy: '' } });
});
