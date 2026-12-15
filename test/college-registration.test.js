// College Registration form (POST /api/college-registrations) against a temporary in-memory MongoDB:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { CareerHubRecord } from '../src/models/index.js';
import { CollegeRegistration } from '../src/models/college-registration.model.js';
import { mobileOf } from '../src/services/college-registration.service.js';

let mongo, client, server, base;
const sent = [];
before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'ingage_test_college'));
  const config = readConfig({ JWT_SECRET: 'c'.repeat(40), ALLOWED_ORIGINS: 'http://localhost:5173', PUBLIC_API_URL: 'http://127.0.0.1:0', FORM_RATE_LIMIT: '5' });
  const mailer = createMailer(config, () => {});
  mailer.send = async (m) => { sent.push(m); };
  const { app } = createApp({ config, mailer, log: () => {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

const call = async (path, body, ip) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(ip ? { 'X-Forwarded-For': ip } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const GOOD = { collegeName: 'PSG College of Technology', collegeEmail: 'Placement@PSGTech.ac.in', contactPersonName: 'Dr. R. Kumar', mobileNumber: '98765 43210',
  institutionType: 'Engineering College', studentCount: '251 – 500', trainingInterest: 'Internship Programme 2026–27', termsAccepted: true };

test('mobile numbers: 10 digits starting 6–9, with or without +91', () => {
  assert.equal(mobileOf('+91 98765 43210'), '+919876543210');
  assert.equal(mobileOf('098765-43210'), '+919876543210');
  for (const bad of ['12345 67890', '98765', '+1 202 555 0100', '']) assert.equal(mobileOf(bad), null, bad);
});

test('the form gets its choices from the server', async () => {
  const o = (await call('/api/college-registrations/options')).body;
  assert.ok(o.institutionTypes.includes('Engineering College') && o.studentCounts.length === 5 && o.trainingInterests.includes('Other'));
});

test('a registration is checked, saved with its own fields, listed in Admin and emailed to staff', async () => {
  const r = await call('/api/college-registrations', GOOD);
  assert.equal(r.status, 201);
  assert.match(r.body.registrationNumber, /^CR-\d{4}-00001$/);
  const d = await CollegeRegistration.findOne({ registrationNumber: r.body.registrationNumber }).lean();
  assert.deepEqual([d.collegeName, d.collegeEmail, d.contactPersonName, d.mobileNumber, d.institutionType, d.studentCount, d.trainingInterest, d.termsAccepted, d.status],
    ['PSG College of Technology', 'placement@psgtech.ac.in', 'Dr. R. Kumar', '+919876543210', 'Engineering College', '251 – 500', 'Internship Programme 2026–27', true, 'new']);
  assert.ok(d.termsAcceptedAt instanceof Date && d.createdAt instanceof Date);
  const h = await CareerHubRecord.findOne({ recordId: d.careerHubRecordId }).lean();
  assert.deepEqual([h.recordType, h.status, h.details.college, h.details.rep, h.details.registrationNumber], ['college', 'pending', 'PSG College of Technology', 'Dr. R. Kumar', r.body.registrationNumber]);
  assert.equal(sent.length, 1); assert.match(sent[0].subject, /College registration CR-.*PSG College of Technology/);
  // a double click / reload: the same registration comes back, nothing is saved twice
  const again = await call('/api/college-registrations', GOOD);
  assert.equal(again.body.registrationNumber, r.body.registrationNumber); assert.equal(again.body.repeated, true);
  assert.equal(await CollegeRegistration.countDocuments(), 1);
  assert.equal(await CareerHubRecord.countDocuments({ recordType: 'college' }), 1);
});

test('every wrong or missing field is named; nothing is saved', async () => {
  const r = await call('/api/college-registrations', { collegeName: 'X', collegeEmail: 'nope', mobileNumber: '123', institutionType: 'Hacker', studentCount: 'lots', trainingInterest: '', termsAccepted: 'yes', $where: '1' }, '10.0.0.9');
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.body.fields).sort(), ['collegeEmail', 'collegeName', 'contactPersonName', 'institutionType', 'mobileNumber', 'studentCount', 'termsAccepted', 'trainingInterest']);
  assert.equal(await CollegeRegistration.countDocuments({ collegeEmail: 'nope' }), 0);
  assert.equal((await call('/api/college-registrations', { ...GOOD, collegeName: '<script>alert(1)</script>' }, '10.0.0.9')).status, 400);
});

test('too many registrations from one connection are refused', async () => {
  let last;
  for (let i = 0; i < 7; i++) last = await call('/api/college-registrations', { ...GOOD, collegeEmail: `c${i}@college.edu` }, '10.0.0.7');
  assert.equal(last.status, 429);
});
