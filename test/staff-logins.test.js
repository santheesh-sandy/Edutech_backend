// Staff logins: Admin → Users adds admins, mentors and coordinators; a coordinator reaches Admin → Ambassadors and nothing else
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { Ambassador, User, StaffMember, LearnerProfile } from '../src/models/index.js';

let mongo, client, server, base, boss, mailFails = false;
const mails = [], PW = 'Passw0rd1';
async function call(method, path, body, cookie) {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !/=$/.test(c)).join('; ') };
}
const signup = (email, password = PW) => call('POST', '/auth/v1/signup', { email, password, details: { fullName: email.split('@')[0] } });
const login = (email, password = PW) => call('POST', '/auth/v1/login', { email, password });
const add = (body, cookie = boss) => call('POST', '/api/admin/staff', { fullName: 'New Person', ...body }, cookie);

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'staff_test'));
  const config = readConfig({ JWT_SECRET: 'test-secret-test-secret-test-secret-1234', PUBLIC_API_URL: 'http://localhost:8787', ALLOWED_ORIGINS: 'https://site.test', REQUIRE_EMAIL_CONFIRM: '0' });
  const made = createApp({ config, mailer: { send: async (m) => { if (mailFails) throw new Error('refused'); mails.push(m); } } });
  server = made.app.listen(0); await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  await signup('boss@example.test');
  await StaffMember.create({ userId: (await User.findOne({ email: 'boss@example.test' }).lean())._id, role: 'admin' });
  boss = (await login('boss@example.test')).cookie;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

test('an admin adds an admin with a password; bad values are refused', async () => {
  for (const [b, why] of [[{ email: 'x', role: 'admin' }, /valid email/], [{ email: 'a@example.test', role: 'owner' }, /role/], [{ email: 'a@example.test', role: 'admin', password: 'short' }, /Password must/], [{ email: 'a@example.test', role: 'admin', fullName: ' ' }, /name/]]) {
    const r = await add(b); assert.equal(r.status, 400); assert.match(r.body.message, why);
  }
  assert.equal(await User.countDocuments({ email: 'a@example.test' }), 0, 'nothing half made');
  const r = await add({ email: 'Second@Example.test', role: 'admin', password: PW });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.data.email, r.body.data.role, r.body.data.emailSent, r.body.data.passwordKept], ['second@example.test', 'admin', null, false]);
  const s = await login('second@example.test');
  assert.deepEqual([s.body.user.isStaff, s.body.user.role, s.body.user.details.fullName], [true, 'admin', 'New Person']);
  assert.equal((await call('GET', '/rest/v1/staff-dashboard', null, s.cookie)).status, 200);
  assert.equal(await LearnerProfile.countDocuments({ email: 'second@example.test' }), 1);
});

test('a coordinator: Ambassadors only, everything else of Admin is refused by the server', async () => {
  await add({ email: 'coord@example.test', role: 'coordinator', password: PW });
  const s = await login('coord@example.test'), c = s.cookie;
  assert.deepEqual([s.body.user.isStaff, s.body.user.role], [true, 'coordinator']);
  const a = await Ambassador.create({ ambassadorType: 'student', fullName: 'Nila', email: 'nila@example.test', phone: '9876543210', college: 'AU', department: 'CSE', status: 'pending', referralCode: 'SA-AAAAAA', createdAt: new Date() });
  const list = await call('GET', '/api/admin/ambassadors', null, c);
  assert.deepEqual([list.status, list.body.data.length], [200, 1]);
  assert.equal((await call('PATCH', '/api/admin/ambassadors/' + a._id, { status: 'active' }, c)).status, 200);
  assert.equal((await Ambassador.findById(a._id).lean()).status, 'active');
  assert.equal((await call('GET', '/api/admin/ambassadors/' + a._id + '/members', null, c)).status, 200);
  for (const [m, p, b] of [['GET', '/rest/v1/staff-dashboard'], ['GET', '/rest/v1/login-accounts'], ['DELETE', '/rest/v1/login-accounts', { emails: ['second@example.test'] }], ['GET', '/api/admin/payment-errors'], ['GET', '/api/admin/new-forms'],
    ['GET', '/api/admin/learner-detail?email=second@example.test'], ['GET', '/api/admin/packages'], ['GET', '/api/admin/skills-packages'], ['GET', '/api/admin/live-jobs'], ['GET', '/api/admin/website/courses'], ['GET', '/api/admin/media'],
    ['POST', '/api/admin/staff', { email: 'more@example.test', fullName: 'M', role: 'admin', password: PW }], ['DELETE', '/api/admin/staff/' + a._id]]) assert.equal((await call(m, p, b, c)).status, 403, m + ' ' + p);
  for (const p of ['student-records', 'college-registrations', 'course-batches', 'mentor-questions']) assert.deepEqual((await call('GET', '/rest/v1/' + p, null, c)).body.data, [], p);
  assert.ok((await call('GET', '/rest/v1/learner-profiles', null, c)).body.data.every((p) => p.email === 'coord@example.test'), 'only their own profile');
  assert.notEqual((await call('PUT', '/rest/v1/course-catalog', { courseNumber: 5, title: 'x' }, c)).status, 200);
});

test('only admins manage staff logins; nobody changes or removes themselves; removed access ends at once', async () => {
  await add({ email: 'mentor@example.test', role: 'mentor', password: PW });
  const mentor = (await login('mentor@example.test')).cookie;
  assert.equal((await call('GET', '/rest/v1/login-accounts', null, mentor)).status, 200);
  assert.equal((await add({ email: 'more@example.test', role: 'admin', password: PW }, mentor)).status, 403);
  assert.equal((await add({ email: 'more@example.test', role: 'admin', password: PW }, '')).status, 401);
  const all = (await call('GET', '/rest/v1/login-accounts', null, boss)).body.data, id = (e) => all.find((u) => u.email === e).id;
  assert.equal((await add({ email: 'boss@example.test', role: 'mentor' })).status, 400);
  assert.equal((await call('DELETE', '/api/admin/staff/' + id('boss@example.test'), null, boss)).status, 400);
  const r = await add({ email: 'mentor@example.test', role: 'coordinator' });
  assert.deepEqual([r.body.data.role, r.body.data.passwordKept], ['coordinator', true]);
  assert.equal((await call('GET', '/rest/v1/login-accounts', null, mentor)).status, 403, 'the open login follows the new role');
  assert.equal((await call('DELETE', '/api/admin/staff/' + id('mentor@example.test'), null, boss)).status, 200);
  assert.equal((await call('GET', '/api/admin/ambassadors', null, mentor)).status, 403);
  assert.equal((await call('DELETE', '/api/admin/staff/' + id('mentor@example.test'), null, boss)).status, 404);
});

test('no password: a link is emailed; a password nobody proved does not open Admin', async () => {
  mails.length = 0;
  const r = await add({ email: 'link@example.test', role: 'coordinator', redirectTo: 'https://site.test/courses' });
  assert.equal(r.body.data.emailSent, true); assert.equal(mails[0].to, 'link@example.test'); assert.match(mails[0].text, /choose your password[^]*type=recovery/);
  assert.equal((await login('link@example.test')).status, 400);
  // signed up earlier by someone unknown, email never proven
  await signup('early@example.test', 'Stranger1'); const old = (await login('early@example.test', 'Stranger1')).cookie;
  await new Promise((r) => setTimeout(r, 1100));
  mailFails = true;
  const e = await add({ email: 'early@example.test', role: 'admin' }); mailFails = false;
  assert.deepEqual([e.body.data.passwordKept, e.body.data.emailSent], [false, false]);
  assert.equal((await login('early@example.test', 'Stranger1')).status, 400);
  assert.equal((await call('GET', '/rest/v1/login-accounts', null, old)).status, 403, 'nor the login they still have open');
  // a proven email keeps its own password
  await signup('own@example.test'); await User.updateOne({ email: 'own@example.test' }, { $set: { emailVerifiedAt: new Date() } });
  assert.equal((await add({ email: 'own@example.test', role: 'admin', password: 'Another11' })).body.data.passwordKept, true);
  assert.equal((await login('own@example.test')).body.user.role, 'admin');
});
