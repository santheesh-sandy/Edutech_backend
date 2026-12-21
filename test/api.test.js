// End-to-end API tests against a temporary in-memory MongoDB:  npm test
import { test, before, after } from 'node:test';
import { ObjectId } from 'mongodb';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';

let mongo, client, db, server, base, mailer;
const ORIGIN = 'http://localhost:5173';

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'ingage_test'));
  const config = readConfig({ JWT_SECRET: 'x'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0' });
  mailer = createMailer(config, () => {});
  const { app } = createApp({ config, mailer, log: () => {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  config.publicUrl = base;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'POST', body, token, headers = {}, raw } = {}) {
  const h = { Origin: ORIGIN, ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined && !raw) h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, { method, headers: h, body: raw ? body : body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { j = t; }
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

const send = (method) => (path, body, token) => call('/rest/v1/' + path, { method, body, token });
const get = (path, token) => call('/rest/v1/' + path, { method: 'GET', token });
const post = send('POST'), put = send('PUT'), patch = send('PATCH'), del = send('DELETE');
const signup = (email, password = 'Passw0rd1', details = {}) => call('/auth/v1/signup', { body: { email, password, details } });
const login = async (email, password = 'Passw0rd1') => (await call('/auth/v1/login', { body: { email, password } })).body;

let alice, bob, admin;

test('sign up, duplicate refused, log in, refresh', async () => {
  const a = await signup('Alice@Example.test', 'Passw0rd1', { fullName: 'Alice', phone: '9876543210' });
  assert.equal(a.status, 200);
  assert.equal(a.body.user.email, 'alice@example.test');
  assert.equal(a.body.session, null, 'sign-up does not sign in');
  assert.equal(a.body.needsLogin, true);
  assert.deepEqual(Object.keys(a.body.user).sort(), ['details', 'email', 'id', 'linkedAccounts', 'signInMethod'], 'only the fields the site uses');
  alice = await login('alice@example.test');
  const named = await call('/auth/v1/login', { body: { email: 'alice@example.test', password: 'Passw0rd1' } });
  assert.equal(named.body.user.id, alice.user.id);
  assert.equal(named.body.user.isStaff, false);
  assert.equal(named.body.user.role, 'student');
  assert.ok(named.body.access_token);
  assert.deepEqual((await call('/auth/v1/login-options', { method: 'GET' })).body, { googleClientId: null }, 'only what the Google button needs');
  assert.equal((await call('/auth/v1/refresh-session', { body: { refreshToken: named.body.refresh_token } })).status, 200);
  const dup = await signup('alice@example.test');
  assert.equal(dup.status, 400); assert.match(dup.body.message, /already registered/);
  const bad = await call('/auth/v1/login', { body: { email: 'alice@example.test', password: 'wrongpass1' } });
  assert.equal(bad.status, 400);
  const ok = await call('/auth/v1/login', { body: { email: 'alice@example.test', password: 'Passw0rd1' } });
  assert.equal(ok.status, 200);
  // the answer has no tokens: they are in HttpOnly, SameSite=Strict cookies
  const raw = await fetch(base + '/auth/v1/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'alice@example.test', password: 'Passw0rd1' }) });
  const rawText = await raw.text();
  assert.doesNotMatch(rawText, /access_token|refresh_token|eyJ/, 'no token in the JSON');
  assert.deepEqual(Object.keys(JSON.parse(rawText)).sort(), ['expiresAt', 'expiresIn', 'user']);
  const sc = raw.headers.getSetCookie();
  assert.ok(sc.some((c) => /^ig_at=eyJ.+; Path=\/; .*HttpOnly; SameSite=Strict/.test(c)), sc.join(' | '));
  assert.ok(sc.some((c) => /^ig_rt=.+; Path=\/auth\/v1; .*HttpOnly; SameSite=Strict/.test(c)));
  assert.equal(raw.headers.get('cache-control'), 'no-store');
  const ck = cookiesOf(raw), jar = 'ig_at=' + ck.ig_at + '; ig_rt=' + ck.ig_rt;
  const viaCookie = await call('/auth/v1/user', { method: 'GET', headers: { Cookie: jar } });
  assert.equal(viaCookie.status, 200, 'the cookie signs the request in'); assert.equal(viaCookie.body.email, 'alice@example.test');
  const otherSite = await call('/auth/v1/user', { method: 'GET', headers: { Cookie: jar, Origin: 'https://evil.example' } });
  assert.equal(otherSite.status, 401, 'another site cannot use the cookie');
  const rfc = await call('/auth/v1/refresh-session', { body: {}, headers: { Cookie: jar } });
  assert.equal(rfc.status, 200, 'refresh with the cookie');
  const out = await call('/auth/v1/logout', { body: {}, headers: { Cookie: 'ig_rt=' + rfc.body.refresh_token } });
  assert.equal(out.status, 204);
  assert.ok(out.headers.getSetCookie().every((c) => /Max-Age=0/.test(c)), 'logout clears both cookies');
  assert.equal((await call('/auth/v1/refresh-session', { body: {}, headers: { Cookie: 'ig_rt=' + rfc.body.refresh_token } })).status, 401, 'logged-out refresh no longer works');
  const rf = await call('/auth/v1/refresh-session', { body: { refreshToken: ok.body.refresh_token } });
  assert.equal(rf.status, 200);
  const again = await call('/auth/v1/refresh-session', { body: { refreshToken: ok.body.refresh_token } });
  assert.equal(again.status, 401, 'a refresh token works once');
  await signup('bob@example.test'); bob = await login('bob@example.test');
  await signup('admin@example.test'); admin = await login('admin@example.test');
  await db.collection('staffMembers').insertOne({ userId: new ObjectId(admin.user.id), role: 'admin', createdAt: new Date() });
  const me = await call('/auth/v1/user', { method: 'GET', token: alice.access_token });
  assert.equal(me.body.email, 'alice@example.test');
  const staff = await login('admin@example.test');
  assert.equal(staff.user.isStaff, true);
  assert.equal(staff.user.role, 'admin');
  const updated = await call('/auth/v1/user', { method: 'PUT', token: alice.access_token, body: { details: { role: 'admin', isStaff: true } } });
  assert.equal(updated.body.isStaff, false);
  assert.equal(updated.body.role, 'student');
});

test('sign-up answers go to the learner profile; the account keeps sign-in data only', async () => {
  const email = 'dina@example.test';
  assert.equal((await signup(email, 'Passw0rd1', { fullName: 'Dina', phone: '9876500000', currentSituation: 'college', careerGoal: 'Job', photoUrl: 'x', anything: { a: 1 } })).status, 200);
  const u = await db.collection('users').findOne({ email }), p = await db.collection('learnerProfiles').findOne({ userId: u._id });
  assert.deepEqual(Object.keys(u).sort(), ['_id', 'createdAt', 'email', 'emailConfirmedAt', 'fullName', 'lastSignInAt', 'linkedAccounts', 'passwordHash', 'phone', 'signInMethod']);
  assert.deepEqual([p.fullName, p.currentSituation, p.careerGoal], ['Dina', 'college', 'Job']);
  assert.equal((await signup('eve@example.test', 'Passw0rd1', { fullName: 'Eve', currentSituation: 'nonsense' })).status, 400);
  assert.equal(await db.collection('users').countDocuments({ email: 'eve@example.test' }), 0);
  await db.collection('users').deleteOne({ email }); await db.collection('learnerProfiles').deleteOne({ userId: u._id });
});

test('profiles: made at sign-up, own row only, staff see all', async () => {
  const own = await get('learner-profiles?mine=true', alice.access_token);
  assert.deepEqual([own.body.data.length, own.body.data[0].fullName, own.body.data[0].email], [1, 'Alice', 'alice@example.test']);
  assert.deepEqual((await get('learner-profiles?mine=true&fields=phone', alice.access_token)).body.data, [{ phone: '9876543210' }]);
  const other = await get('learner-profiles?userId=' + alice.user.id, bob.access_token);
  assert.deepEqual(other.body.data, []);
  const up = await put('learner-profiles', { currentSituation: 'college', careerGoal: 'Job', email: 'boss@example.test' }, alice.access_token);
  assert.equal(up.status, 200);
  assert.equal((await get('learner-profiles?mine=true', alice.access_token)).body.data[0].email, 'alice@example.test', 'the email is the one of the account');
  const hack = await put('learner-profiles', { userId: alice.user.id, careerGoal: 'x' }, bob.access_token);
  assert.equal(hack.status, 403);
  const all = await get('learner-profiles?fields=userId,email', admin.access_token);
  assert.equal(all.body.data.length, 3);
  const anon = await get('learner-profiles');
  assert.deepEqual(anon.body.data, []);
});

test('the address is saved on the profile, for its owner', async () => {
  const save = (values) => put('learner-profiles', values, alice.access_token);
  const address = { address: '1 Main Street', city: 'Chennai', state: 'Tamil Nadu', pinCode: '600001' };
  const saved = (await save(address)).body.data;
  assert.deepEqual(Object.fromEntries(Object.keys(address).map((k) => [k, saved[k]])), address, 'the answer is the saved profile');
  for (const pinCode of ['12', 'abcdef', '6000011', 600]) assert.equal((await save({ pinCode })).status, 400);
  assert.equal((await save({ address: 'x'.repeat(151) })).status, 400);
  const dash = (token) => call('/rest/v1/learner-dashboard', { method: 'GET', token });
  assert.equal((await dash(alice.access_token)).body.data.profile.pinCode, '600001');
  assert.ok(!JSON.stringify((await dash(bob.access_token)).body).includes('1 Main Street'));
  assert.ok(!JSON.stringify((await call('/rest/v1/staff-dashboard', { method: 'GET', token: admin.access_token })).body).includes('1 Main Street'), 'the Admin overview does not load addresses');
  assert.equal((await save({ pinCode: null })).body.data.pinCode, null, 'can be removed');
});

test('Save profile: one request saves the profile and the account, and answers with the saved details', async () => {
  const save = (values, token = alice.access_token) => put('learner-profiles', { userId: alice.user.id, ...values }, token);
  const account = async () => (await call('/auth/v1/user', { method: 'GET', token: alice.access_token })).body.details;
  const before = await account();
  const r = await save({ fullName: 'Alice New', phone: '9123456780', college: 'PSG', city: 'Coimbatore' });
  assert.equal(r.status, 200);
  const { fullName, phone, college, city } = r.body.data;
  assert.deepEqual({ fullName, phone, college, city }, { fullName: 'Alice New', phone: '9123456780', college: 'PSG', city: 'Coimbatore' });
  assert.deepEqual(await account(), { ...before, fullName: 'Alice New', phone: '9123456780' });
  await put('learner-profiles', { userId: alice.user.id, careerGoal: 'Job' }, alice.access_token);
  assert.equal((await account()).phone, '9123456780', 'saving other fields leaves the account alone');
  assert.equal((await save({ fullName: 'Hacked' }, bob.access_token)).status, 403);
  assert.equal((await account()).fullName, 'Alice New');
  const back = await save({ fullName: 'Alice', phone: null });
  assert.equal(back.body.data.phone, null);
  assert.equal((await account()).phone, undefined);
});

test('learner_state: enrolments saved per learner', async () => {
  // a learner cannot enrol themselves: a course with no payment or registration on the server is dropped
  const s = await put('learning-progress', { enrollments: [{ courseNumber: 1, transactionId: 'T1', completedLessons: [] }], lmsData: {} }, alice.access_token);
  assert.equal(s.status, 200);
  const r0 = await get('learning-progress?mine=true', alice.access_token);
  assert.deepEqual(r0.body.data[0].enrollments, [], 'self-enrolment refused');
  // Scan QR & pay → staff approve → the course may be added
  const payment = { courseNumber: 1, amount: 499, upiReference: '555500001111', billing: { name: 'Alice' } };
  assert.equal((await post('payment-requests', payment, alice.access_token)).status, 400, 'no such course');
  await db.collection('courses').insertOne({ courseNumber: 1, title: 'IT Network', courseType: 'portal' });
  const pr = await post('payment-requests', payment, alice.access_token);
  assert.equal(pr.status, 200);
  const { id: prId, submittedAt, ...sentBack } = pr.body.data;
  assert.ok(submittedAt);
  assert.deepEqual(sentBack, { courseNumber: 1, courseTitle: 'IT Network', amount: 499, upiReference: '555500001111', status: 'pending', decidedAt: null });
  assert.equal((await get('payment-requests?mine=true', alice.access_token)).body.data[0].email, 'alice@example.test', 'the server knows who pays');
  const ok = await patch('payment-requests/' + prId, { status: 'approved' }, admin.access_token);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.status, 'approved'); assert.ok(ok.body.data.decidedAt);
  await db.collection('courses').deleteOne({ courseNumber: 1 });
  const s2 = await put('learning-progress', { enrollments: [{ courseNumber: 1, transactionId: 'T1', amountPaid: 1, completedLessons: ['a'] }, { courseNumber: 2 }], lmsData: { x: 1 } }, alice.access_token);
  assert.equal(s2.status, 200);
  const r = await get('learning-progress?mine=true', alice.access_token);
  assert.deepEqual(r.body.data[0].enrollments.map((e) => e.courseNumber), [1], 'paid course kept, unpaid course 2 dropped');
  assert.equal(r.body.data[0].enrollments[0].amountPaid, 499, 'amount comes from the approved payment, not the browser');
  // progress is the learner's; payment details stay as the server has them
  await put('learning-progress', { enrollments: [{ courseNumber: 1, amountPaid: 0, paymentMethod: 'free', completedLessons: ['a', 'b'] }] }, alice.access_token);
  const r2 = await get('learning-progress?mine=true', alice.access_token);
  assert.deepEqual(r2.body.data[0].enrollments[0].completedLessons, ['a', 'b']);
  assert.equal(r2.body.data[0].enrollments[0].amountPaid, 499);
  const b = await get('learning-progress?userId=' + alice.user.id, bob.access_token);
  assert.deepEqual(b.body.data, []);
});

test('doubts: learners ask, staff answer and delete', async () => {
  const ins = await post('mentor-questions', [{ question: 'What is VLAN?', courseName: 'Network', askedFrom: 'chat' }], alice.access_token);
  assert.equal(ins.status, 200);
  const mine = await get('mentor-questions?mine=true&sort=-askedAt&limit=100', alice.access_token);
  assert.equal(mine.body.data.length, 1);
  const id = mine.body.data[0].questionNumber;
  assert.equal(typeof id, 'number');
  const no = await patch('mentor-questions/' + id, { answerText: 'x' }, alice.access_token);
  assert.equal(no.status, 403);
  const yes = await patch('mentor-questions/' + id, { answerText: 'A virtual LAN' }, admin.access_token);
  assert.equal(yes.status, 200);
  assert.ok(yes.body.data.answeredAt, 'the server notes when');
  assert.equal(String((await db.collection('learnerQuestions').findOne({ questionNumber: id })).answeredBy), admin.user.id, 'and who answered');
  assert.equal((await patch('mentor-questions/999999', { answerText: 'x' }, admin.access_token)).status, 404);
  assert.equal((await del('mentor-questions', {}, admin.access_token)).status, 400, 'never deletes without ids');
  assert.equal((await del('mentor-questions', { ids: [id] }, alice.access_token)).status, 403);
  assert.deepEqual((await del('mentor-questions', { ids: [id] }, admin.access_token)).body.data, [id]);
});

test('site_courses: everyone reads, only staff write', async () => {
  const no = await put('course-catalog', [{ courseNumber: 7, content: { title: 'X' } }], alice.access_token);
  assert.equal(no.status, 403);
  const yes = await put('course-catalog', [{ courseNumber: 7, content: { title: 'Robotics' }, isDeleted: false }], admin.access_token);
  assert.equal(yes.status, 200);
  const pub = await call('/rest/v1/course-catalog', { method: 'GET' });
  assert.equal((await put('course-catalog', [{ courseNumber: 7, content: {} }], alice.access_token)).status, 403);
  assert.deepEqual(pub.body, [{ courseNumber: 7, content: { title: 'Robotics' }, isDeleted: false }]);
  assert.deepEqual((await get('course-catalog?courseNumber=7,8')).body, pub.body, 'only the courses asked for');
  assert.deepEqual((await get('course-catalog?courseNumber=8')).body, []);
});

test('payment_requests: UTR once, one pending per course, staff decide', async () => {
  await db.collection('courses').insertMany([3, 4].map((courseNumber) => ({ courseNumber, title: 'IoT ' + courseNumber, courseType: 'portal' })));
  const v = { courseNumber: 3, amount: 4999, upiReference: '123456789012', billing: { name: 'Alice' } };
  assert.equal((await post('payment-requests', v, alice.access_token)).status, 200);
  const dupUtr = await post('payment-requests', { ...v, courseNumber: 4 }, alice.access_token);
  assert.equal(dupUtr.status, 409); assert.equal(dupUtr.body.message, 'This UTR has already been submitted.');
  const second = await post('payment-requests', { ...v, upiReference: '123456789013' }, alice.access_token);
  assert.equal(second.status, 409); assert.match(second.body.message, /already have a payment under verification/);
  // the old request format (a database instruction around the data) is refused
  assert.equal((await post('payment-requests', { action: 'insert', filters: [], values: v, returning: true }, alice.access_token)).status, 400);
  const badUtr = await post('payment-requests', { ...v, upiReference: '12' }, alice.access_token);
  assert.equal(badUtr.status, 400);
  const selfApprove = await post('payment-requests', { ...v, upiReference: '999999999999', status: 'approved' }, alice.access_token);
  assert.equal(selfApprove.status, 403);
  const list = await get('payment-requests?courseNumber=3&sort=-submittedAt&limit=1000', admin.access_token);
  assert.equal(list.body.data.length, 1);
  const dec = await patch('payment-requests/' + list.body.data[0].id, { status: 'approved' }, admin.access_token);
  assert.equal(dec.status, 200);
  assert.equal((await patch('payment-requests/' + list.body.data[0].id, { status: 'pending' }, alice.access_token)).status, 403);
  assert.equal((await patch('payment-requests/nonsense', { status: 'approved' }, admin.access_token)).status, 404);
  assert.equal((await get('payment-requests?since=' + new Date(Date.now() + 60000).toISOString(), admin.access_token)).body.data.length, 0);
  assert.equal((await get('payment-requests?since=2020-01-01&fields=id', admin.access_token)).body.data.length, 2);
  for (const wrong of ['nope=1', 'limit=x', 'since=x', 'courseNumber[$ne]=1', 'fields=passwordHash', 'sort=nope', 'limit=1&limit=2']) assert.equal((await get('payment-requests?' + wrong, admin.access_token)).status, 400, wrong);
  await db.collection('courses').deleteMany({ courseNumber: { $in: [3, 4] } });
  const bobs = await get('payment-requests', bob.access_token);
  assert.deepEqual(bobs.body.data, []);
});

test('hub_records: public forms, own student record, staff all', async () => {
  const form = await post('career-records', { recordType: 'registration', details: { name: 'Bob', email: 'Bob@Example.test', course: 'Data Analytics', amount: 3000 } });
  assert.equal(form.status, 200);
  const sneaky = await post('career-records', { recordType: 'student', status: 'active', details: { email: 'x@y.z' } });
  assert.equal(sneaky.status, 403);
  const staffRows = await put('career-records', [
    { recordType: 'batch', status: 'open', isDeleted: false, details: { batch: 'Morning', course: 'Data Analytics' } },
    { recordType: 'student', status: 'active', isDeleted: false, details: { code: 'ING-000001', email: 'bob@example.test', courses: ['Data Analytics'] } },
  ], admin.access_token);
  assert.equal(staffRows.status, 200);
  const anon = await get('career-records?fields=recordType,details');
  assert.deepEqual(anon.body.data, [], 'visitors read nothing here');
  const prog = await post('career-records', { recordType: 'course', status: 'active', details: { title: 'X', price: 1 } }, admin.access_token);
  assert.equal(prog.status, 400, 'programs are kept in courses only');
  const mine = await get('career-records?recordType=student&mine=true&limit=1', bob.access_token);
  assert.equal(mine.body.data[0].details.code, 'ING-000001');
  const notMine = await get('career-records?recordType=student', alice.access_token);
  assert.deepEqual(notMine.body.data, []);
  const all = await get('career-records?fields=recordId,recordType,status,email&sort=-createdAt&offset=0&limit=1000', admin.access_token);
  assert.equal(all.body.data.length, 3);
  const reg = all.body.data.find((r) => r.recordType === 'registration');
  assert.equal(reg.email, 'bob@example.test', 'email worked out from details.email');
  // a registration left "invited" by the old invite step; the student sets a password → hub_password_set: it is Verified,
  // with the date saved (no "Invited" / "Password created" statuses any more)
  await put('career-records', [{ recordId: reg.recordId, recordType: 'registration', status: 'invited', isDeleted: false, details: { name: 'Bob', email: 'bob@example.test' } }], admin.access_token);
  const n = await call('/rest/v1/confirm-password-setup', { token: bob.access_token });
  assert.equal(n.body.data, 1);
  const after = await get('career-records?recordId=' + reg.recordId, admin.access_token);
  assert.equal(after.body.data[0].status, 'verified');
  assert.match(after.body.data[0].details.passwordAt, /^\d{4}-/);
  assert.equal((await del('career-records', { ids: [reg.recordId] }, alice.access_token)).status, 403);
});

test('learner dashboard uses the signed-in user and ignores supplied identity', async () => {
  const path = '/rest/v1/learner-dashboard?userId=' + admin.user.id;
  assert.equal((await call(path, { method: 'GET' })).status, 401);
  const result = await call(path, { method: 'GET', token: alice.access_token });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('cache-control'), /no-store/);
  const { profile, progress, payments, student } = result.body.data;
  assert.equal(profile.fullName, (await get('learner-profiles', alice.access_token)).body.data[0].fullName);
  assert.deepEqual(progress?.enrollments, (await get('learning-progress', alice.access_token)).body.data[0]?.enrollments);
  const ownPayments = await get('payment-requests?fields=id', alice.access_token);
  assert.deepEqual(payments.map((p) => p.id).sort(), ownPayments.body.data.map((p) => p.id).sort());
  if (student) assert.equal(student.details.email, alice.user.email);
  const other = await call(path, { method: 'GET', token: admin.access_token });
  assert.equal(other.status, 200);
  assert.deepEqual(other.body.data.payments, []);
  const invited = await call(path, { method: 'GET', token: bob.access_token });
  assert.equal(invited.body.data.student.details.email, bob.user.email);
});

test('staff dashboard checks current membership and keeps learner avatars private', async () => {
  const path = '/rest/v1/staff-dashboard';
  assert.equal((await call(path, { method: 'GET' })).status, 401);
  assert.equal((await call(path, { method: 'GET', token: alice.access_token })).status, 403);
  const result = await call(path, { method: 'GET', token: admin.access_token });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('cache-control'), /no-store/);
  const data = result.body.data;
  assert.ok(data.staff.some((p) => p.userId === admin.user.id));
  assert.ok(data.profiles.some((p) => p.userId === alice.user.id));
  assert.ok(data.profiles.every((p) => !('profilePhoto' in p)));
  // The earlier mentor test deleted its question. Compare with the current staff view.
  const questions = await get('mentor-questions?fields=questionNumber', admin.access_token);
  assert.deepEqual(data.questions.map((x) => x.questionNumber).sort(), questions.body.data.map((x) => x.questionNumber).sort());
  assert.ok(data.payments.length && data.progress.length);
  assert.equal((await get('login-accounts', alice.access_token)).status, 403);
});

test('login-accounts (staff only)', async () => {
  assert.equal((await get('login-accounts', alice.access_token)).status, 403);
  const acc = await get('login-accounts', admin.access_token);
  assert.equal(acc.body.data.length, 3);
  assert.ok(!('passwordHash' in acc.body.data[0]));
  assert.equal(acc.body.data.find((u) => u.email === 'admin@example.test').staffRole, 'admin');
});

test('storage: resumes, receipts, course media rules and signed links', async () => {
  const pdf = Buffer.from('%PDF-1.4 test');
  const up = (bucket, path, token, type = 'application/pdf', upsert = false) => call(`/storage/v1/object/${bucket}/${path}`, { body: pdf, raw: true, token, headers: { 'Content-Type': type, 'x-upsert': String(upsert) } });
  assert.equal((await up('resumes', `${alice.user.id}/resume.pdf`, alice.access_token, 'application/pdf', true)).status, 200);
  assert.equal((await up('resumes', `${alice.user.id}/resume.pdf`, alice.access_token, 'application/pdf', true)).status, 200, 'replace own resume');
  assert.equal((await up('resumes', `${alice.user.id}/resume.pdf`, bob.access_token)).status, 403);
  assert.equal((await up('receipts', 'registration/r1.pdf')).status, 200, 'anyone uploads a receipt');
  assert.equal((await up('receipts', 'registration/r1.pdf')).status, 409, 'no overwrite');
  assert.equal((await up('receipts', 'other/r1.pdf')).status, 403);
  assert.equal((await up('receipts', 'registration/x.exe', null, 'application/x-msdownload')).status, 415);
  assert.equal((await up('course-media', 'c1/intro.pdf', alice.access_token)).status, 403);
  assert.equal((await up('course-media', 'c1/intro.pdf', admin.access_token)).status, 200);
  const sign = (bucket, path, token) => call(`/storage/v1/object/sign/${bucket}/${path}`, { body: { expiresIn: 600 }, token });
  assert.equal((await sign('receipts', 'registration/r1.pdf', alice.access_token)).status, 400, 'learners cannot open receipts');
  const s1 = await sign('receipts', 'registration/r1.pdf', admin.access_token);
  assert.equal(s1.status, 200);
  const file = await fetch(s1.body.signedUrl);
  assert.equal(file.status, 200); assert.equal(await file.text(), '%PDF-1.4 test');
  assert.equal((await sign('course-media', 'c1/intro.pdf', alice.access_token)).status, 200, 'alice is enrolled in course 1');
  assert.equal((await sign('course-media', 'c1/intro.pdf', bob.access_token)).status, 400, 'bob is not');
  assert.equal((await sign('resumes', `${alice.user.id}/resume.pdf`, admin.access_token)).status, 200, 'staff read resumes');
  const part = await fetch(s1.body.signedUrl, { headers: { Range: 'bytes=0-3' } });
  assert.equal(part.status, 206); assert.equal(await part.text(), '%PDF');
});

test('email links: invite (new account), sign in once, set password; password reset', async () => {
  // only staff may create an account by invite
  const anon = await call('/auth/v1/otp', { body: { email: 'new.student@example.test', createUser: true } });
  assert.equal(anon.status, 403, 'no invite without a staff session');
  assert.equal((await call('/auth/v1/otp', { body: { email: 'new.student@example.test', createUser: true }, token: alice.access_token })).status, 403, 'learners cannot invite');
  const inv = await call('/auth/v1/otp', { body: { email: 'new.student@example.test', createUser: true, details: { fullName: 'New Student' }, redirectTo: ORIGIN + '/set-password' }, token: admin.access_token });
  assert.equal(inv.status, 200);
  const link = mailer.sent.at(-1).text.match(/https?:\/\/\S+/)[0];
  const v = await fetch(link, { redirect: 'manual' });
  assert.equal(v.status, 302);
  const loc = v.headers.get('location');
  assert.ok(loc.startsWith(ORIGIN + '/set-password#signed_in=1'), loc);
  assert.doesNotMatch(loc, /access_token|refresh_token|eyJ/, 'no tokens in the address');
  const p = new URLSearchParams(loc.split('#')[1]);
  assert.equal(p.get('type'), 'magiclink');
  p.set('access_token', cookiesOf(v).ig_at);
  assert.ok(p.get('access_token'), 'the link signs in with the cookie');
  const used = await fetch(link, { redirect: 'manual' });
  assert.match(used.headers.get('location'), /#error=access_denied/, 'a link works once');
  const pw = await call('/auth/v1/user', { method: 'PUT', body: { password: 'NewPass123' }, token: p.get('access_token') });
  assert.equal(pw.status, 200);
  assert.equal((await call('/auth/v1/login', { body: { email: 'new.student@example.test', password: 'NewPass123' } })).status, 200);
  assert.equal((await call('/auth/v1/otp', { body: { email: 'nobody@example.test' } })).status, 400, 'no account made without createUser');
  const rec = await call('/auth/v1/recover', { body: { email: 'alice@example.test', redirectTo: 'https://evil.example/' } });
  assert.equal(rec.status, 200);
  const rl = mailer.sent.at(-1).text.match(/https?:\/\/\S+/)[0];
  const back = (await fetch(rl, { redirect: 'manual' })).headers.get('location');
  assert.ok(back.startsWith(ORIGIN), 'never redirects to a site that is not allowed: ' + back);
  assert.match(back, /type=recovery/);
});

test('settings, CORS and unknown tables', async () => {
  const s = await call('/auth/v1/login-options', { method: 'GET' });
  assert.equal(s.status, 200);
  assert.equal(s.headers.get('access-control-allow-origin'), ORIGIN);
  const evil = await fetch(base + '/auth/v1/login-options', { headers: { Origin: 'https://evil.example' } });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.equal((await get('users', admin.access_token)).status, 404, 'accounts are never readable as a table');
  assert.equal((await post('staff', { userId: alice.user.id, role: 'admin' }, alice.access_token)).status, 404, 'the staff list has no address at all');
});

test('security: file content must match its type, uploads set safe headers', async () => {
  const fake = await call('/storage/v1/object/receipts/registration/fake.pdf', { body: Buffer.from('<html><script>alert(1)</script></html>'), raw: true, headers: { 'Content-Type': 'application/pdf' } });
  assert.equal(fake.status, 415, 'a web page renamed to .pdf is refused');
  const txt = await call(`/storage/v1/object/resumes/${alice.user.id}/cv.txt`, { body: Buffer.from('<script>alert(1)</script>'), raw: true, token: alice.access_token, headers: { 'Content-Type': 'text/plain' } });
  assert.equal(txt.status, 415, 'script in a text résumé is refused');
});

test('security: a new password signs out other devices, keeps this one', async () => {
  await signup('carol@example.test', 'Passw0rd1');
  const login = () => call('/auth/v1/login', { body: { email: 'carol@example.test', password: 'Passw0rd1' } });
  const a = (await login()).body, b = (await login()).body;
  const pw = await call('/auth/v1/user', { method: 'PUT', body: { password: 'Passw0rd2', refreshToken: a.refresh_token }, token: a.access_token });
  assert.equal(pw.status, 200);
  assert.equal((await call('/auth/v1/refresh-session', { body: { refreshToken: b.refresh_token } })).status, 401, 'other device signed out');
  assert.equal((await call('/auth/v1/refresh-session', { body: { refreshToken: a.refresh_token } })).status, 200, 'this device stays signed in');
});

test('removed APIs stay removed: one address for each thing, only what the pages use', async () => {
  const gone = [
    ['GET', '/api/website/menu'], ['GET', '/api/payments/config'], ['GET', '/auth/v1/settings'], ['POST', '/auth/v1/token?grant_type=password'],
    ['GET', '/rest/v1/site_courses'], ['POST', '/rest/v1/profiles'], ['POST', '/rest/v1/staff'], ['POST', '/rest/v1/rpc/is_staff'], ['POST', '/rest/v1/rpc/check-staff-access'], ['POST', '/rest/v1/rpc/login-accounts'],
    ['POST', '/rest/v1/learner-profiles'], ['POST', '/rest/v1/learning-progress'], ['POST', '/rest/v1/course-catalog'],
    ['POST', '/functions/v1/chat'], ['GET', '/api/admin/ping'], ['GET', '/api/courses/2'], ['GET', '/api/payments/ING1'],
    ['GET', '/api/payments'], ['GET', '/api/forms'], ['GET', '/api/forms/64b000000000000000000001'], ['PATCH', '/api/forms/64b000000000000000000001'], ['GET', '/api/forms/64b000000000000000000001/attachment'],
    ['GET', '/api/admin/website/jobs'], ['GET', '/api/admin/website/hackathons'], ['GET', '/api/admin/website/coupons'], ['GET', '/api/admin/website/search-entries'],
  ];
  for (const [method, path] of gone) assert.equal((await call(path, { method, body: method === 'GET' ? undefined : {}, token: admin.access_token })).status, 404, path);
  for (const path of ['/api/forms/types', '/api/forms/stats']) assert.equal((await call(path, { method: 'GET', token: admin.access_token })).status, 404, path);
});

test('Admin deletes a student: the account and all its data are erased, payments and staff accounts are kept', async () => {
  const email = 'gone@example.test';
  await signup(email); const g = await login(email); const uid = new ObjectId(g.user.id), by = { userId: uid };
  const now = new Date();
  await db.collection('learnerProfiles').updateOne(by, { $set: { email, fullName: 'Gone' } }, { upsert: true });
  await db.collection('learnerProgress').updateOne(by, { $set: { lmsData: {} } }, { upsert: true });
  await db.collection('learnerEnrollments').insertOne({ userId: uid, courseNumber: 3, amountPaid: 0 });
  await db.collection('learnerModuleProgress').insertOne({ userId: uid, courseNumber: 3 });
  for (const c of ['learnerQuizResults', 'learnerCertificates', 'learnerResumes', 'learnerQuestions', 'learnerJobApplications', 'learnerSubscriptions',
    'skillAssessments', 'skillAssessmentScores', 'skillAssessmentAnswers', 'skillAssessmentAttempts']) await db.collection(c).insertOne({ userId: uid, createdAt: now });
  await db.collection('upiQrPayments').insertOne({ userId: uid, email, courseNumber: 3, amount: 499, upiReference: '999988887777', status: 'approved', submittedAt: now });
  const rows = await put('career-records', [
    { recordType: 'student', status: 'active', isDeleted: false, details: { email: 'Gone@Example.test', code: 'ING-9' } },
    { recordType: 'user', status: 'active', isDeleted: false, details: { email } },
    { recordType: 'user', status: 'active', isDeleted: false, details: { email: 'admin@example.test' } },
    { recordType: 'registration', status: 'pending', isDeleted: false, details: { email: 'reg@example.test', name: 'R' } },
  ], admin.access_token);
  assert.equal(rows.status, 200);
  const list = (await get('career-records?fields=recordId,recordType,email&limit=1000', admin.access_token)).body.data;
  const id = (k, e) => list.find((r) => r.recordType === k && r.email === e).recordId;

  assert.equal((await del('career-records', { ids: [id('student', email)] }, admin.access_token)).status, 200);
  assert.equal(await db.collection('users').countDocuments({ email }), 0, 'the login account is gone');
  assert.equal((await call('/auth/v1/login', { body: { email, password: 'Passw0rd1' } })).status, 400, 'they cannot sign in');
  for (const c of ['loginSessions', 'learnerProfiles', 'learnerProgress', 'learnerEnrollments', 'learnerModuleProgress', 'learnerQuizResults', 'learnerCertificates',
    'learnerResumes', 'learnerQuestions', 'learnerJobApplications', 'learnerSubscriptions', 'skillAssessments', 'skillAssessmentScores', 'skillAssessmentAnswers', 'skillAssessmentAttempts']) {
    assert.equal(await db.collection(c).countDocuments(by), 0, c + ' is erased');
  }
  assert.equal(await db.collection('registrationsAndStudents').countDocuments({ email, recordType: { $in: ['student', 'user'] } }), 0, 'its user row goes too');
  assert.equal(await db.collection('upiQrPayments').countDocuments(by), 1, 'payment records are kept');

  // a staff member's row: the row goes, the staff account stays
  assert.equal((await del('career-records', { ids: [id('user', 'admin@example.test')] }, admin.access_token)).status, 200);
  assert.equal(await db.collection('users').countDocuments({ email: 'admin@example.test' }), 1, 'staff accounts are never erased here');
  // a registration is erased, not moved to a bin
  assert.equal((await del('career-records', { ids: [id('registration', 'reg@example.test')] }, admin.access_token)).status, 200);
  assert.equal(await db.collection('registrationsAndStudents').countDocuments({ email: 'reg@example.test' }), 0);
});
