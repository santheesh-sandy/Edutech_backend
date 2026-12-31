// Internships and jobs collected from the openings list, matched to the courses and stored in liveJobs. No network: jobFetch is a stub.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { ALL_MODELS } from '../src/models/index.js';
import { coursesFor } from '../src/services/job-course-match.js';
import { lastFriday } from '../src/services/live-jobs.service.js';
import { openingsOf, monthlyPay, parseDate } from '../src/services/job-feed.js';

const ORIGIN = 'http://localhost:5173', DAY = 864e5;
let mongo, client, db, server, base, staff, learner, svc, reply;
const on = (days) => new Date(Date.now() + days * DAY).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).replace(/ /g, '-').replace('Sept', 'Sep');
const HEAD = '"ID","Type","Role","Company","Domain","Location","Stipend","Experience","Last date","Apply link","Source","First seen","Last checked"';
const line = (role, o = {}) => ['x', o.type || 'Internship', role, o.company || 'Acme', '', o.place ?? 'Chennai', o.pay || '', '', o.last ?? on(5), o.link || 'https://jobs.test/' + encodeURIComponent(role), 'Unstop', on(-3), on(-1)].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
const feed = (...rows) => ({ date: on(-1), internships: '', freshers: '', feed: '', openings: [HEAD, ...rows].join('\n') });
const js = (data) => 'window.DATA = ' + JSON.stringify(data) + ';\n';

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'ingage_live_jobs'));
  for (const m of ALL_MODELS) await m.createIndexes();
  const config = readConfig({ JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0', JOB_FEED_URL: 'https://list.test/data.js', JOB_SHEET_ID: 'none' });
  const jobFetch = async (url) => { assert.equal(url, 'https://list.test/data.js'); return reply(); };
  const { app, services } = createApp({ config, mailer: createMailer(config, () => {}), jobFetch, log: () => {} });
  svc = services.liveJobs;
  server = app.listen(0); await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  await db.collection('courses').insertMany([
    { courseNumber: 6, title: 'Cyber Security Essentials', courseType: 'portal' }, { courseNumber: 17, title: 'Digital Marketing', courseType: 'portal' },
    { courseNumber: 23, title: 'Embedded System Design', courseType: 'portal' }, { courseNumber: 10, title: 'IoT Applications (ESP32)', courseType: 'portal', isHidden: true },
    { courseNumber: 900001, title: 'Data Analyst', courseType: 'jobRole' },
  ]);
  for (const [email, isStaff] of [['boss@x.test', true], ['kid@x.test', false]]) {
    await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1', details: { fullName: 'A' } } });
    if (isStaff) await db.collection('staffMembers').insertOne({ userId: (await db.collection('users').findOne({ email }))._id, role: 'admin', createdAt: new Date() });
  }
  staff = (await call('/auth/v1/login', { body: { email: 'boss@x.test', password: 'Passw0rd1' } })).token;
  learner = (await call('/auth/v1/login', { body: { email: 'kid@x.test', password: 'Passw0rd1' } })).token;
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
const send = (text) => { reply = () => new Response(text); };
const titles = async () => (await get('/api/live-jobs')).body.data.map((j) => j.title).sort();

test('titles are matched to the right courses; sales, HR and casino work to none', () => {
  const all = [...Array(25).keys()].map((i) => ({ courseNumber: i + 1, title: 'x' })).concat([27, 103, 104, 105, 106, 107, 108].map((n) => ({ courseNumber: n, title: 'x' })));
  const of = (t) => coursesFor(t, all);
  assert.deepEqual(of('Cyber Security Internship'), [6]);
  assert.deepEqual(of('Embedded Software Intern'), [10, 16, 23]);
  assert.deepEqual(of('Flutter Developer'), [7]);
  assert.deepEqual(of('UI/UX Designer'), [25]);
  assert.deepEqual(of('Software Test Automation Engineer'), [24]);
  assert.deepEqual(of('Unity Development Intern'), [4, 5, 19, 20, 103]);
  assert.deepEqual(of('GenAI & Machine Learning Intern'), [107]);
  assert.ok(of('CNC Machine Operator').includes(27));
  for (const t of ['Business Development Executive', 'HR Intern', 'AI Campus Ambassador Internship', 'Intern - Game Design (Slot) - Casino', 'Software Engineer', 'Sales Intern', '']) assert.deepEqual(of(t), [], t);
  // a course added by Admin: its own name or one of its job roles
  const own = [{ courseNumber: 200, title: 'Blockchain Development', jobRoles: ['Solidity Developer'] }];
  assert.deepEqual(coursesFor('Solidity Intern', own), [200]);
  assert.deepEqual(coursesFor('Blockchain Engineer', own), [200]);
  assert.deepEqual(coursesFor('Java Developer', own), []);
});

test('the list: closed, repeated and unsafe rows are left out; dates and pay are read', () => {
  const now = new Date();
  const L = openingsOf({ ...feed(line('A Intern', { pay: 'Rs 10,000 to 12,000 a month', place: 'Bangalore (hybrid)' }), line('A Intern'), line('Old', { last: on(-1) }), line('Today', { last: on(0) }), line('Bad', { link: 'javascript:alert(1)' }), line('Bad2', { link: 'www.jobs.test' })),
    internships: `"Role","Organisation","Location","Stipend (per month)","Last date","Link","Date checked"\n"Apprentice, IT","BEL","Chennai","Not stated","Not stated","https://b.test/1","${on(-2)}"\n"IT Support","BEL","Chennai","Not stated","Not stated","https://b.test/3","${on(-2)}"\n"Stale","Y","","","","https://b.test/2","${on(-60)}"` }, now);
  assert.deepEqual(L.map((j) => j.title), ['IT Support', 'A Intern', 'Today'], 'no apprenticeship');
  assert.deepEqual([L[0].jobType, L[0].payText, L[0].closesAt, L[0].monthlyPay], ['Internship', '', null, null]);
  assert.deepEqual([L[1].cities, L[1].monthlyPay, L[1].jobType], [['Bengaluru'], 10000, 'Internship']);
  assert.equal(monthlyPay('Rs 3,00,000 to 4,80,000 a year'), 25000);
  assert.equal(monthlyPay('Unpaid'), 0);
  assert.equal(parseDate('05-Jan-2027').toISOString(), '2027-01-04T18:30:00.000Z');
});

test('update: matching openings are stored flat, hidden courses are not used, closed ones disappear', async () => {
  send(js(feed(line('Cyber Security Internship'), line('Embedded Software Intern'), line('SEO Internship', { place: 'Remote' }), line('Sales Intern'), line('Cyber Security Apprentice'))));
  assert.equal((await call('/api/admin/live-jobs/refresh')).status, 401);
  assert.equal((await call('/api/admin/live-jobs/refresh', { token: learner })).status, 403);
  const r = await call('/api/admin/live-jobs/refresh', { token: staff });
  assert.deepEqual([r.status, r.body.data], [200, { found: 4, matched: 3, added: 3, closed: 0 }]);
  const doc = await db.collection('liveJobs').findOne({ title: 'Embedded Software Intern' });
  assert.deepEqual([doc.courseNumbers, doc.isOpen, doc.isHidden, doc.companyName], [[23], true, false, 'Acme'], 'course 10 is hidden');
  assert.ok(Object.values(doc).every((v) => v === null || typeof v !== 'object' || v instanceof Date || v._bsontype || Array.isArray(v)), 'nothing nested');
  const pub = await get('/api/live-jobs');
  assert.equal(pub.body.data.length, 3);
  assert.deepEqual(pub.body.courses.map((c) => c.courseNumber), [6, 17, 23]);
  await db.collection('liveJobs').insertOne({ jobKey: 'old', jobType: 'Apprenticeship', title: 'Saved earlier', companyName: 'X', courseNumbers: [6], isOpen: true, isHidden: false, updatedAt: new Date() });
  assert.ok(!(await titles()).includes('Saved earlier'), 'an apprenticeship saved earlier is not shown');
  await db.collection('liveJobs').deleteOne({ jobKey: 'old' });
  const some = (await get('/api/live-jobs?courses=17,99')).body;
  assert.deepEqual([some.data.map((j) => j.title), some.courses.map((c) => c.courseNumber)], [['SEO Internship'], [17]], 'only the courses asked for');
  assert.deepEqual((await get('/api/live-jobs?courses=x')).body.data, []);
  for (const k of ['isHidden', '_id', 'applyLink', 'payText', 'monthlyPay']) assert.ok(pub.body.data.every((j) => !(k in j)), k + ' is not sent to visitors');
  assert.match((await get('/api/admin/live-jobs', staff)).body.data[0].applyLink, /^https:/);

  send(js(feed(line('Cyber Security Internship', { pay: 'Rs 9,000 a month' }), line('SEO Internship', { place: 'Remote' }))));
  assert.deepEqual(await svc.refresh(), { found: 2, matched: 2, added: 0, closed: 1 });
  assert.deepEqual(await titles(), ['Cyber Security Internship', 'SEO Internship']);
  assert.equal((await db.collection('liveJobs').findOne({ title: 'Cyber Security Internship' })).monthlyPay, 9000, 'changed facts are updated');
});

test('Admin hides one: learners do not see it, and the next update keeps it hidden', async () => {
  const list = (await get('/api/admin/live-jobs', staff)).body, j = list.data.find((x) => x.title === 'SEO Internship');
  assert.equal(list.status.matched, 2);
  assert.equal((await get('/api/admin/live-jobs', learner)).status, 403);
  assert.equal((await call('/api/admin/live-jobs/' + j.id, { method: 'PATCH', token: learner, body: { isHidden: true } })).status, 403);
  assert.equal((await call('/api/admin/live-jobs/' + j.id, { method: 'PATCH', token: staff, body: { isHidden: 'yes' } })).status, 400);
  assert.equal((await call('/api/admin/live-jobs/zzz', { method: 'PATCH', token: staff, body: { isHidden: true } })).status, 404);
  assert.equal((await call('/api/admin/live-jobs/' + j.id, { method: 'PATCH', token: staff, body: { isHidden: true } })).body.data.isHidden, true);
  assert.deepEqual(await titles(), ['Cyber Security Internship']);
  await svc.refresh();
  assert.deepEqual(await titles(), ['Cyber Security Internship']);
});

test('a list that fails, changes format or is empty changes nothing, and Admin sees why', async () => {
  for (const [bad, why] of [[() => new Response('x', { status: 503 }), /503/], [() => new Response('<html>'), /could not be read/], [() => new Response(js({ a: 1 })), /another format/], [() => new Response(js(feed())), /only 0 matching/]]) {
    reply = bad;
    const r = await call('/api/admin/live-jobs/refresh', { token: staff });
    assert.equal(r.status, 502); assert.match(r.body.message, why);
  }
  assert.deepEqual(await titles(), ['Cyber Security Internship']);
  assert.match((await get('/api/admin/live-jobs', staff)).body.status.error, /only 0/);
});

test('every Friday at 6:00 am India time; a failed try again after an hour; the last date passes', async () => {
  const at = (s) => new Date(s + '+05:30'), rows = () => send(js(feed(...['Cyber Security Internship', 'SEO Internship'].map((t) => line(t, { last: '30-Dec-2099' })))));
  assert.equal(+lastFriday(at('2027-01-08T06:00')), +at('2027-01-08T06:00'));
  assert.equal(+lastFriday(at('2027-01-08T05:59')), +at('2027-01-01T06:00'));
  assert.equal(+lastFriday(at('2027-01-14T23:59')), +at('2027-01-08T06:00'));
  rows();
  await svc.refresh(at('2027-01-05T10:00')); // Admin's "Update now" on a Tuesday
  for (const s of ['2027-01-05T12:00', '2027-01-07T23:00', '2027-01-08T05:50']) assert.equal(await svc.refreshIfDue(at(s)), 'not-due', s);
  reply = () => new Response('x', { status: 500 });
  await assert.rejects(svc.refreshIfDue(at('2027-01-08T06:05')));
  assert.equal(await svc.refreshIfDue(at('2027-01-08T06:15')), 'not-due');
  rows();
  assert.equal(await svc.refreshIfDue(at('2027-01-08T07:05')), 'done');
  for (const s of ['2027-01-08T08:10', '2027-01-09T09:00', '2027-01-14T23:00']) assert.equal(await svc.refreshIfDue(at(s)), 'not-due', s);
  // the server was off on Friday: updated when it starts again
  assert.equal(await svc.refreshIfDue(at('2027-01-17T11:00')), 'done');
  assert.equal(await svc.refreshIfDue(at('2027-01-22T06:01')), 'done', 'the next Friday is kept');
  await db.collection('liveJobs').updateMany({}, { $set: { closesAt: new Date(Date.now() - 1000) } });
  assert.deepEqual(await titles(), []);
});
