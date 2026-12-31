// Student and Faculty Ambassadors: join, approval, own login, who signed up with the link and their progress
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { encrypt } from '../src/services/payment.service.js';
import { Ambassador, User, StaffMember, LearnerEnrollment, LearnerProfile, Course, OnlinePayment } from '../src/models/index.js';

let mongo, client, server, base, admin;
const mails = [];
const nila = { ambassadorType: 'student', fullName: 'Nila K', email: 'Nila@Example.test', phone: '+91 98765 43210', college: 'Anna University', department: 'CSE, 3rd year', password: 'Passw0rd1' };
const PW = 'Passw0rd1', WK = 'ABCDEF0123456789ABCDEF0123456789'; // a test working key

async function call(method, path, body, cookie) {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
  const set = r.headers.getSetCookie();
  return { status: r.status, body: await r.json().catch(() => null), set, cookie: set.map((c) => c.split(';')[0]).filter((c) => !/=$/.test(c)).join('; ') };
}
const amb = (path) => '/api/ambassador/' + path;
async function learner(email, code) {
  const r = await call('POST', '/auth/v1/signup', { email, password: PW, details: { fullName: email.split('@')[0] } }, code && 'ig_ref=' + code);
  assert.ok(r.status < 300, JSON.stringify(r.body));
  return User.findOne({ email }).lean();
}
const settle = () => new Promise((r) => setTimeout(r, 30));

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'ambassador_test'));
  const config = readConfig({ JWT_SECRET: 'test-secret-test-secret-test-secret-1234', PUBLIC_API_URL: 'http://localhost:8787', SITE_URL: 'https://site.test', ALLOWED_ORIGINS: 'https://site.test', REQUIRE_EMAIL_CONFIRM: '0', DAILY_REPORT_EMAIL: 'none', GOOGLE_CLIENT_ID: 'gid',
    CCAVENUE_MERCHANT_ID: '123456', CCAVENUE_ACCESS_CODE: 'AVTEST00AA00AA', CCAVENUE_WORKING_KEY: WK });
  const made = createApp({ config, mailer: { send: async (m) => { mails.push(m); } } });
  server = made.app.listen(0); await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const boss = await learner('boss@example.test');
  await StaffMember.create({ userId: boss._id, role: 'admin' });
  admin = (await call('POST', '/auth/v1/login', { email: 'boss@example.test', password: PW })).cookie;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

test('join: every field is checked, one account per email, and it waits for approval', async () => {
  for (const [bad, why] of [[{ ambassadorType: 'boss' }, /Student or Faculty/], [{ fullName: ' ' }, /full name/], [{ email: 'x' }, /valid email/], [{ email: { $ne: null } }, /valid email/], [{ phone: '12' }, /10-digit/], [{ college: '' }, /college/], [{ department: { a: 1 } }, /department/], [{ password: 'short' }, /assword/]]) {
    const r = await call('POST', amb('join'), { ...nila, ...bad });
    assert.equal(r.status, 400, JSON.stringify(bad)); assert.match(r.body.message, why);
  }
  const r = await call('POST', amb('join'), nila);
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.data.status, r.body.data.referralCode, r.body.data.email, r.body.data.phone], ['pending', null, 'nila@example.test', '9876543210']);
  assert.match(r.set[0], /^ig_amb=.*Path=\/api\/ambassador;.*HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(JSON.stringify(r.body), /password|hash/i);
  assert.equal((await call('GET', amb('members'), null, r.cookie)).status, 403, 'no members before approval');
  assert.equal((await call('POST', amb('join'), { ...nila, ambassadorType: 'faculty' })).status, 409);
  await settle(); assert.match(mails.at(-1).subject, /Student Ambassador request: Nila K/);
  // not approved yet: the code brings nobody in
  const { referralCode } = await Ambassador.findOne({ email: 'nila@example.test' }).lean();
  assert.match(referralCode, /^SA-[A-Z0-9]{6}$/);
  assert.equal((await learner('early@example.test', referralCode)).referredBy, undefined);
});

test('separate logins: wrong password, the other page, learner and admin logins do not mix', async () => {
  assert.equal((await call('POST', amb('login'), { email: nila.email, password: 'Wrong1234', ambassadorType: 'student' })).status, 400);
  assert.equal((await call('POST', amb('login'), { email: nila.email, password: { $ne: 1 }, ambassadorType: 'student' })).status, 400);
  const other = await call('POST', amb('login'), { email: nila.email, password: PW, ambassadorType: 'faculty' });
  assert.equal(other.status, 403); assert.match(other.body.message, /Student Ambassador page/); assert.equal(other.cookie, '');
  const ok = await call('POST', amb('login'), { email: nila.email, password: PW, ambassadorType: 'student' });
  assert.equal(ok.status, 200);
  assert.equal((await call('GET', amb('me'), null, ok.cookie)).body.data.fullName, 'Nila K');
  assert.equal((await call('GET', amb('me'))).status, 401);
  assert.equal((await call('GET', amb('me'), null, admin)).status, 401, 'a website login is not an ambassador login');
  const token = ok.cookie.split('=')[1];
  assert.equal((await call('GET', '/auth/v1/user', null, 'ig_at=' + token)).status, 401, 'an ambassador login is not a website login');
  assert.equal((await call('GET', '/api/admin/ambassadors', null, 'ig_at=' + token)).status, 401);
  assert.equal((await call('GET', amb('me'), null, 'ig_amb=' + admin.split('ig_at=')[1].split(';')[0])).status, 401);
  assert.match((await call('POST', amb('logout'), null, ok.cookie)).set[0], /^ig_amb=;.*Max-Age=0/);
});

test('approved: sign-ups with the link become members, with their courses and progress', async () => {
  const faculty = await call('POST', amb('join'), { ...nila, ambassadorType: 'faculty', email: 'prof@example.test', fullName: 'Prof P' });
  const list = (await call('GET', '/api/admin/ambassadors', null, admin)).body.data;
  assert.deepEqual(list.map((a) => [a.fullName, a.ambassadorType, a.status, a.memberCount]), [['Prof P', 'faculty', 'pending', 0], ['Nila K', 'student', 'pending', 0]]);
  assert.doesNotMatch(JSON.stringify(list), /passwordHash/);
  const set = (id, status, cookie = admin) => call('PATCH', '/api/admin/ambassadors/' + id, { status, pageUrl: 'https://site.test/courses' }, cookie);
  assert.equal((await set(list[1].id, 'active', '')).status, 401);
  assert.equal((await set(list[1].id, 'boss')).status, 400);
  assert.equal((await set('64b000000000000000000001', 'active')).status, 404);
  mails.length = 0;
  for (const a of list) assert.equal((await set(a.id, 'active')).status, 200);
  await settle(); assert.deepEqual(mails.map((m) => m.to).sort(), ['nila@example.test', 'prof@example.test']);
  assert.match(mails.find((m) => m.to === 'nila@example.test').text, /https:\/\/site\.test\/student-ambassador\n/);

  const nilaIn = (await call('POST', amb('login'), { email: nila.email, password: PW })).cookie;
  const code = (await call('GET', amb('me'), null, nilaIn)).body.data.referralCode;
  const arun = await learner('arun@example.test', code), bela = await learner('bela@example.test', code.toLowerCase());
  await learner('chitra@example.test', code);
  assert.equal((await learner('nobody@example.test', 'SA-ZZZZZZ')).referredBy, undefined);
  assert.equal((await learner('plain@example.test')).referredBy, undefined);
  await learner('fac@example.test', list[0].referralCode);
  const enrol = (userId, courseNumber, progressPercent, status) => LearnerEnrollment.create({ userId, courseNumber, courseTitle: 'Course ' + courseNumber, progressPercent, status, amountPaid: 4999, createdAt: new Date() });
  await enrol(arun._id, 5, 40, 'active'); await enrol(arun._id, 6, 100, 'completed'); await enrol(bela._id, 5, 100, 'completed');
  const { totals, members } = (await call('GET', amb('members'), null, nilaIn)).body.data;
  assert.deepEqual(totals, { members: 3, learning: 1, completed: 1, averageProgress: 85 });
  assert.deepEqual(members.map((m) => [m.fullName, m.status, m.progressPercent, m.courses.length]), [['chitra', 'joined', 0, 0], ['bela', 'completed', 100, 1], ['arun', 'learning', 70, 2]]);
  assert.doesNotMatch(JSON.stringify(members), /example\.test|4999/, 'no email or payment');
  assert.deepEqual((await call('GET', amb('members'), null, faculty.cookie)).body.data.members.map((m) => m.fullName), ['fac'], 'each sees only their own');
  const after_ = (await call('GET', '/api/admin/ambassadors', null, admin)).body.data;
  assert.deepEqual(after_.map((a) => a.memberCount), [1, 3]);
  assert.equal((await call('GET', `/api/admin/ambassadors/${list[1].id}/members`, null, admin)).body.data.members.length, 3);
  assert.equal((await call('GET', `/api/admin/ambassadors/${list[1].id}/members`)).status, 401);

  // paused: works at once, for the login that is open too
  await set(list[1].id, 'paused'); mails.length = 0;
  assert.equal((await call('GET', amb('members'), null, nilaIn)).status, 403);
  assert.equal((await learner('late@example.test', code)).referredBy, undefined);
  await set(list[1].id, 'active'); await settle(); assert.equal(mails.length, 0, 'approved only once');
});

test('referral code at checkout: same price, a member once it is paid, never moved to another ambassador', async () => {
  const [sa, fa] = (await Ambassador.find().sort({ ambassadorType: -1 }).lean()).map((a) => a.referralCode);
  const check = (code, cookie) => call('GET', amb('referral/') + code, null, cookie);
  assert.deepEqual((await check(sa.toLowerCase())).body.data, { referralCode: sa, fullName: 'Nila K', ambassadorType: 'student' });
  assert.equal((await check('SA-ZZZZZZ')).status, 400);
  await Course.create([71, 72].map((courseNumber) => ({ courseNumber, courseType: 'portal', title: 'Course ' + courseNumber, slug: 'c-' + courseNumber, fee: 2000 })));
  const login = async (email) => { await learner(email); return (await call('POST', '/auth/v1/login', { email, password: PW })).cookie; };
  const order = (body, cookie) => call('POST', '/api/payments/ccavenue/order', body, cookie);
  const answer = (o, order_status = 'Success') => fetch(base + '/api/payments/ccavenue/response', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ encResp: encrypt(new URLSearchParams({ order_id: o.body.orderId, order_status, amount: o.body.amount.toFixed(2), currency: 'INR' }).toString(), WK) }) });
  const by = async (email) => String((await User.findOne({ email }).lean()).referredBy || '');
  const id = async (code) => String((await Ambassador.findOne({ referralCode: code }).lean())._id);

  const devi = await login('devi@example.test');
  const wrong = await order({ courseNumber: 71, referralCode: 'SA-ZZZZZZ' }, devi);
  assert.equal(wrong.status, 400); assert.match(wrong.body.message, /referral code is not valid/);
  const o = await order({ courseNumber: 71, referralCode: ' ' + sa.toLowerCase() }, devi);
  assert.equal(o.status, 200, JSON.stringify(o.body)); assert.equal(o.body.amount, 2000, 'no effect on the price');
  await answer(o, 'Failure'); assert.equal(await by('devi@example.test'), '', 'not paid: not a member');
  const o2 = await order({ courseNumber: 71, referralCode: sa }, devi); await answer(o2);
  assert.equal(await by('devi@example.test'), await id(sa));
  assert.equal((await OnlinePayment.findOne({ orderNumber: o2.body.orderId }).lean()).referralCode, sa);
  const nilaIn = (await call('POST', amb('login'), { email: nila.email, password: PW })).cookie;
  assert.equal((await call('GET', amb('members'), null, nilaIn)).body.data.members[0].fullName, 'devi', 'newest member first');
  // the first ambassador stays
  assert.equal((await order({ courseNumber: 72, referralCode: fa }, devi)).body.code, 'already_referred');
  assert.equal((await check(fa, devi)).status, 400); assert.equal((await check(sa, devi)).status, 200);
  assert.equal((await order({ courseNumber: 72 }, devi)).status, 200, 'no code: as before');
  assert.equal((await check(sa, await login(nila.email.toLowerCase()))).body.code, 'own_referral');

  // Fee Payment form, before the buyer has an account: linked at sign-up
  const registration = { name: 'Esha', email: 'esha@example.test', phone: '9876543210', course: 'Course 71' };
  const r = await order({ registration, referralCode: fa }); assert.equal(r.status, 200, JSON.stringify(r.body)); await answer(r);
  await learner('esha@example.test'); assert.equal(await by('esha@example.test'), await id(fa));
});

test('forgot password: same answer for every email, the link works once and ends older logins', async () => {
  const old = (await call('POST', amb('login'), { email: nila.email, password: PW })).cookie;
  mails.length = 0;
  const unknown = await call('POST', amb('forgot-password'), { email: 'who@example.test' });
  const known = await call('POST', amb('forgot-password'), { email: nila.email, pageUrl: 'https://evil.test/x' });
  assert.deepEqual(known.body, unknown.body); assert.equal(mails.length, 1);
  const [, token] = /https:\/\/site\.test\/student-ambassador#reset=([\w-]+)/.exec(mails[0].text);
  assert.equal((await call('POST', amb('reset-password'), { token, password: 'weak' })).status, 400);
  assert.equal((await call('POST', amb('reset-password'), { password: 'NewPass123' })).status, 400);
  assert.equal((await call('POST', amb('reset-password'), { token, password: 'NewPass123' })).status, 200);
  assert.equal((await call('POST', amb('reset-password'), { token, password: 'NewPass456' })).status, 400, 'works once');
  assert.equal((await call('GET', amb('me'), null, old)).status, 401);
  assert.equal((await call('POST', amb('login'), { email: nila.email, password: PW })).status, 400);
  assert.equal((await call('POST', amb('login'), { email: nila.email, password: 'NewPass123' })).status, 200);
});

test('Continue with Google: joins without a password, logs in, and is never fooled by an unproven email', async (t) => {
  const real = globalThis.fetch, people = { tara: { email: 'Tara@Example.test', name: 'Tara S', sub: 'g1' }, nila: { email: 'nila@example.test', name: 'Nila', sub: 'g2' }, omar: { email: 'omar@example.test', name: 'Omar', sub: 'g3' }, fake: { email: 'x@example.test', sub: 'g4', unverified: true } };
  const json = (o) => new Response(JSON.stringify(o));
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, o) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/')) return json({ aud: u.endsWith('other') ? 'another-site' : 'gid' });
    if (u.startsWith('https://www.googleapis.com/')) { const p = people[o.headers.Authorization.slice(7)] || {}; return json({ ...p, email_verified: !p.unverified }); }
    return real(url, o);
  };
  const google = (accessToken, ambassadorType = 'student') => call('POST', amb('google-login'), { accessToken, ambassadorType });
  assert.equal((await google('other')).status, 401); assert.equal((await google('fake')).status, 401); assert.equal((await google('')).status, 400);
  // new: the form gets the name and email, nothing is saved before it is sent
  const r = await google('tara'); assert.equal(r.status, 200); assert.equal(r.cookie, '');
  const { joinToken, ...who } = r.body.data.join;
  assert.deepEqual(who, { email: 'tara@example.test', fullName: 'Tara S' });
  assert.equal(await Ambassador.countDocuments({ email: who.email }), 0);
  assert.equal((await call('GET', amb('me'), null, 'ig_amb=' + joinToken)).status, 401, 'the form token is not a login');
  const form = { ambassadorType: 'student', fullName: 'Tara S', phone: '9876543210', college: 'PSG', department: 'ECE' };
  assert.equal((await call('POST', amb('join'), { ...form, joinToken: 'x' })).body.code, 'join_expired');
  const j = await call('POST', amb('join'), { ...form, email: 'someone@else.test', joinToken }); assert.equal(j.status, 201);
  assert.equal(j.body.data.email, 'tara@example.test', 'the email Google confirmed, not the typed one');
  assert.equal((await call('GET', amb('me'), null, j.cookie)).status, 200);
  assert.equal((await call('POST', amb('login'), { email: who.email, password: PW })).body.code, 'no_password');
  const back = await google('tara'); assert.equal(back.body.data.fullName, 'Tara S'); assert.match(back.cookie, /^ig_amb=/);
  assert.equal((await google('tara', 'faculty')).status, 403);
  assert.equal(await Ambassador.countDocuments({ email: who.email }), 1, 'one record');
  // an email proven before (password link above): both ways work
  assert.equal((await google('nila')).status, 200);
  assert.equal((await call('POST', amb('login'), { email: nila.email, password: 'NewPass123' })).status, 200);
  // someone else joined with Omar's email first: their password and login end when Omar comes with Google
  const thief = await call('POST', amb('join'), { ...form, email: 'omar@example.test', password: PW });
  assert.equal((await google('omar')).status, 200);
  assert.equal((await call('GET', amb('me'), null, thief.cookie)).status, 401);
  assert.equal((await call('POST', amb('login'), { email: 'omar@example.test', password: PW })).status, 400);
});

test('a learner becomes an ambassador with the login they have, and logs in with it', async () => {
  const login = async (email) => (await call('POST', '/auth/v1/login', { email, password: PW })).cookie;
  const open = (cookie, ambassadorType = 'student') => call('POST', amb('learner-login'), { ambassadorType }, cookie);
  const u = await learner('kavi@example.test');
  await LearnerProfile.updateOne({ userId: u._id }, { $set: { fullName: 'Kavi R', phone: '9876500000', college: 'PSG' } });
  assert.equal((await open()).status, 401);
  const me = await login('kavi@example.test'), r = await open(me);
  assert.equal(r.cookie, '', 'nothing is saved before the form is sent');
  const { joinToken, ...known } = r.body.data.join;
  assert.deepEqual(known, { email: 'kavi@example.test', fullName: 'Kavi R', phone: '9876500000', college: 'PSG' });
  const j = await call('POST', amb('join'), { ambassadorType: 'student', fullName: 'Kavi R', phone: '9876500000', college: 'PSG', department: 'CSE', joinToken });
  assert.equal(j.status, 201); assert.equal(j.body.data.status, 'pending');
  assert.equal((await call('GET', amb('me'), null, j.cookie)).body.data.email, 'kavi@example.test');
  const back = await open(me); assert.match(back.cookie, /^ig_amb=/); assert.equal((await open(me, 'faculty')).body.code, 'other_type');
  assert.equal((await call('GET', '/api/admin/ambassadors', null, admin)).body.data.find((a) => a.email === 'kavi@example.test').isLearner, true);
  // logging out of the learner account ends the ambassador login of this browser too
  assert.ok((await call('POST', '/auth/v1/logout', {}, me)).set.some((c) => /^ig_amb=;.*Path=\/api\/ambassador; Max-Age=0/.test(c)));
  // joined with a password before: a learner whose email is not confirmed cannot open it, a confirmed one can
  await call('POST', amb('join'), { ...nila, email: 'zoya@example.test' });
  const z = await learner('zoya@example.test'), zoya = await login('zoya@example.test');
  await User.updateOne({ _id: z._id }, { $set: { emailVerifiedAt: null } });
  assert.equal((await open(zoya)).body.code, 'email_not_proven');
  await User.updateOne({ _id: z._id }, { $set: { emailVerifiedAt: new Date() } });
  assert.equal((await open(zoya)).status, 200);
  assert.equal(await Ambassador.countDocuments({ email: 'zoya@example.test' }), 1);
});

test('student dashboard: the learner login shows the ambassador account, and connects one with another email once', async () => {
  const login = async (email) => (await call('POST', '/auth/v1/login', { email, password: PW })).cookie;
  const open = (cookie, body = {}) => call('POST', amb('learner-login'), body, cookie);
  const badge = async (cookie) => (await call('GET', '/rest/v1/learner-dashboard', null, cookie)).body.data.ambassador;
  await call('POST', amb('join'), { ...nila, email: 'mani.college@example.test', fullName: 'Mani' });
  const u = await learner('mani@example.test'), mani = await login('mani@example.test');
  assert.equal(await badge(mani), null, 'not an ambassador');
  assert.ok((await open(mani)).body.data.join, 'no account with this email');
  const wrong = await open(mani, { email: 'mani.college@example.test', password: 'Wrong1234' });
  assert.equal(wrong.body.code, 'invalid_credentials'); assert.equal(wrong.cookie, '');
  assert.equal((await open(mani, { email: 'mani.college@example.test', password: { $ne: 1 } })).status, 400);
  assert.equal(await badge(mani), null);
  const ok = await open(mani, { email: 'Mani.College@example.test', password: PW });
  assert.equal(ok.body.data.fullName, 'Mani'); assert.match(ok.cookie, /^ig_amb=/);
  assert.deepEqual(await badge(mani), { ambassadorType: 'student', status: 'pending' });
  assert.equal((await open(mani)).body.data.email, 'mani.college@example.test', 'the student login is enough from now on');
  assert.equal((await call('POST', amb('login'), { email: 'mani.college@example.test', password: PW })).status, 200, 'its own login still works');
  // the code of the connected account is their own, although the email is another
  await Ambassador.updateOne({ learnerUserId: u._id }, { $set: { status: 'active' } });
  const { referralCode } = await Ambassador.findOne({ learnerUserId: u._id }).lean();
  assert.equal((await call('GET', amb('referral/') + referralCode, null, mani)).body.code, 'own_referral');
  // the same email, not confirmed: the password connects it
  await call('POST', amb('join'), { ...nila, email: 'ravi@example.test' });
  const r = await learner('ravi@example.test'), ravi = await login('ravi@example.test');
  await User.updateOne({ _id: r._id }, { $set: { emailVerifiedAt: null } });
  assert.equal((await open(ravi)).body.code, 'email_not_proven');
  assert.equal((await open(ravi, { email: 'ravi@example.test', password: PW })).status, 200);
  assert.equal((await open(ravi)).status, 200);
});

test('too many wrong passwords are stopped', async () => {
  let last; for (let i = 0; i < 12; i++) last = await call('POST', amb('login'), { email: 'guess@example.test', password: 'Wrong1234' });
  assert.equal(last.status, 429);
});
