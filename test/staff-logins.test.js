// Staff logins: Admin → Users adds admins, mentors, coordinators (Ambassadors only) and industry logins (Jobs & internships only)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { Ambassador, CompanyOpening, Course, User, StaffMember, LearnerProfile } from '../src/models/index.js';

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
  assert.equal(list.status, 200); assert.equal(list.body.data.length, 2, 'the student and their own code');
  // one code of their own, like a student ambassador
  const own = list.body.data.find((x) => x.isMine), seen = (await call('GET', '/api/admin/ambassadors', null, c)).body.data.filter((x) => x.isMine);
  assert.match(own.referralCode, /^CA-[A-Z0-9]{6}$/); assert.deepEqual([own.ambassadorType, own.status], ['coordinator', 'active']);
  assert.deepEqual(seen.map((x) => x.referralCode), [own.referralCode], 'the same one every time');
  await Promise.all([1, 2, 3].map(() => call('GET', '/api/admin/ambassadors', null, c))); assert.equal(await Ambassador.countDocuments({ ambassadorType: 'coordinator' }), 1);
  await fetch(base + '/auth/v1/signup', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'ig_ref=' + own.referralCode }, body: JSON.stringify({ email: 'joined@example.test', password: PW, details: { fullName: 'Joined One' } }) });
  assert.deepEqual((await call('GET', '/api/admin/ambassadors/' + own.id + '/members', null, c)).body.data.members.map((x) => x.fullName), ['Joined One'], 'who joined with the code');
  assert.equal((await call('GET', '/api/admin/ambassadors/' + own.id + '/message', null, c)).status, 400);
  assert.equal((await call('POST', '/api/ambassador/join', { ambassadorType: 'coordinator', fullName: 'Xx Yy', email: 'x@example.test', phone: '9876543210', college: 'AU', department: 'CSE', password: PW })).status, 400, 'nobody joins as a coordinator');
  const msg = '/api/admin/ambassadors/' + a._id + '/message';
  assert.equal((await call('GET', msg, null, c)).status, 409, 'no message before approval: the link does not work yet');
  for (const status of ['active', 'paused']) assert.equal((await call('PATCH', '/api/admin/ambassadors/' + a._id, { status }, c)).status, 403, 'a coordinator does not ' + status);
  assert.equal((await Ambassador.findById(a._id).lean()).status, 'pending');
  assert.equal((await call('PATCH', '/api/admin/ambassadors/' + a._id, { status: 'active' }, boss)).status, 200);
  const m = (await call('GET', msg + '?pageUrl=' + encodeURIComponent('https://site.test/courses'), null, c)).body.data;
  assert.match(m.text, /happy to have you as a Student Ambassador of InGage EduTech!/); assert.ok(m.text.includes('https://site.test/courses?ref=SA-AAAAAA'));
  for (const t of [m.text, m.html]) { assert.match(t, /7\.5%/); assert.match(t, /Team InGage EduTech/); assert.doesNotMatch(t, /Nila|coord/i, 'no name of a person'); }
  mails.length = 0;
  const sent = await call('POST', msg, { pageUrl: 'https://evil.test/x' }, c);
  assert.equal(sent.status, 200); assert.equal(mails[0].to, 'nila@example.test'); assert.ok(mails[0].text.includes('https://site.test/courses?ref=SA-AAAAAA'), 'only our own site in the link');
  assert.ok((await call('GET', '/api/admin/ambassadors', null, c)).body.data.find((x) => !x.isMine).welcomeSentAt);
  mailFails = true; assert.equal((await call('POST', msg, {}, c)).status, 502); mailFails = false;
  await call('POST', msg, {}, c); assert.equal((await call('POST', msg, {}, c)).status, 429, 'not again and again');
  await Ambassador.updateOne({ _id: a._id }, { $set: { ambassadorType: 'faculty' } });
  const f = (await call('GET', msg, null, c)).body.data; assert.match(f.text, /Faculty Ambassador/); assert.doesNotMatch(f.text, /7\.5%/, 'the benefits are for students');
  assert.equal((await call('GET', '/api/admin/ambassadors/' + a._id + '/members', null, c)).status, 200);
  for (const [m, p, b] of [['GET', '/rest/v1/staff-dashboard'], ['GET', '/rest/v1/login-accounts'], ['DELETE', '/rest/v1/login-accounts', { emails: ['second@example.test'] }], ['GET', '/api/admin/payment-errors'], ['GET', '/api/admin/new-forms'],
    ['GET', '/api/admin/learner-detail?email=second@example.test'], ['GET', '/api/admin/packages'], ['GET', '/api/admin/skills-packages'], ['GET', '/api/admin/live-jobs'], ['POST', '/api/admin/live-jobs', {}], ['GET', '/api/admin/website/courses'], ['GET', '/api/admin/media'],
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

test('a coordinator code stops with the role and works again with it', async () => {
  const made = await add({ email: 'coord2@example.test', role: 'coordinator', password: PW }), c = (await login('coord2@example.test')).cookie;
  const L = (await call('GET', '/api/admin/ambassadors', null, c)).body.data, code = L.find((x) => x.isMine).referralCode, st = async () => (await Ambassador.findOne({ referralCode: code }).lean()).status;
  assert.equal(L.filter((x) => x.ambassadorType === 'coordinator').length, 1, 'not the codes of other coordinators');
  assert.equal((await call('GET', '/api/admin/ambassadors', null, boss)).body.data.filter((x) => x.ambassadorType === 'coordinator').length, 2, 'an admin sees them all');
  await call('DELETE', '/api/admin/staff/' + made.body.data.id, null, boss); assert.equal(await st(), 'paused');
  await add({ email: 'coord2@example.test', role: 'coordinator' }); assert.equal(await st(), 'active');
  await add({ email: 'coord2@example.test', role: 'mentor' }); assert.equal(await st(), 'paused');
});

test('an industry login: adds, changes, hides and deletes openings of the courses, and reaches nothing else', async () => {
  await add({ email: 'industry@example.test', role: 'industry', password: PW });
  await Course.collection.insertMany([{ courseNumber: 6, title: 'Cyber', courseType: 'portal' }, { courseNumber: 17, title: 'Marketing', courseType: 'portal' }]);
  const s = await login('industry@example.test'), c = s.cookie, P = '/api/admin/live-jobs';
  assert.deepEqual([s.body.user.isStaff, s.body.user.role], [true, 'industry']);
  const row = { courseNumbers: [17, 6, 6, 999, 'x'], clientCompany: ' Acme Ltd ', industrySector: 'Automotive', employmentType: 'Internship', roleDomain: 'SOC Analyst', vacancies: '5', eligibility: 'B.E', experience: 'Fresher', location: 'Chennai / Remote', salaryStipend: '₹10,000 a month', perksBenefits: 'Food', isAdmin: true };
  for (const [k, v, why] of [['clientCompany', ' ', /Client Company/], ['roleDomain', '', /Role/], ['employmentType', 'Any', /Employment Type/], ['vacancies', 0, /Vacancies/], ['vacancies', '2.5', /Vacancies/], ['location', 'x'.repeat(201), /too long/], ['clientCompany', { $gt: '' }, /Client Company/], ['courseNumbers', [], /course/], ['courseNumbers', [999], /course/], ['courseNumbers', { $gt: 0 }, /course/]]) {
    const r = await call('POST', P, { ...row, [k]: v }, c); assert.equal(r.status, 400, k); assert.match(r.body.message, why);
  }
  const made = await call('POST', P, row, c); assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.data.id, saved = await CompanyOpening.findById(id).lean();
  assert.deepEqual([saved.clientCompany, saved.vacancies, saved.courseNumbers, saved.isAdmin], ['Acme Ltd', 5, [6, 17], undefined]); assert.ok(saved.createdBy);
  // learners: by course, without the salary
  const pub = async (q) => (await call('GET', '/api/live-jobs' + q)).body.data, one = (await pub('?courses=6'))[0];
  assert.deepEqual([one.title, one.companyName, one.jobType, one.vacancies, one.courseNumbers, one.cities], ['SOC Analyst', 'Acme Ltd', 'Internship', 5, [6], ['Chennai', 'Remote']]);
  assert.doesNotMatch(JSON.stringify(one), /10,000|salary/i); assert.deepEqual([(await pub('')).length, (await pub('?courses=3')).length], [1, 0]);
  const up = await call('PUT', P + '/' + id, { ...row, vacancies: 8, courseNumbers: [17] }, c); assert.deepEqual([up.body.data.vacancies, up.body.data.courseNumbers], [8, [17]]);
  assert.equal((await pub('?courses=6')).length, 0, 'moved to the other course');
  assert.equal((await call('PATCH', P + '/' + id, { isHidden: true }, c)).body.data.isHidden, true); assert.equal((await pub('')).length, 0);
  for (const who of [c, boss]) { const l = (await call('GET', P, null, who)).body; assert.deepEqual([l.added.length, l.added[0].isHidden, l.added[0].salaryStipend, l.courses.length], [1, true, '₹10,000 a month', 2]); }
  assert.equal((await call('PUT', P + '/nope', row, c)).status, 404);
  for (const [m, p, b] of [['GET', '/api/admin/ambassadors'], ['GET', '/rest/v1/staff-dashboard'], ['GET', '/rest/v1/login-accounts'], ['GET', '/api/admin/packages'], ['POST', '/api/admin/staff', { email: 'm@example.test', fullName: 'M', role: 'admin', password: PW }]]) assert.equal((await call(m, p, b, c)).status, 403, p);
  await signup('student@example.test'); const st = (await login('student@example.test')).cookie;
  for (const [m, p] of [['GET', P], ['POST', P], ['PUT', P + '/' + id], ['DELETE', P + '/' + id]]) { assert.equal((await call(m, p, m === 'GET' ? null : row, st)).status, 403); assert.equal((await call(m, p, m === 'GET' ? null : row)).status, 401); }
  assert.equal((await call('DELETE', P + '/' + id, null, c)).status, 200); assert.equal((await call('DELETE', P + '/' + id, null, c)).status, 404);
  assert.equal(await CompanyOpening.countDocuments(), 0);
});
