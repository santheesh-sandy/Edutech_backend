// The 9 PM report: who enrolled, what they paid, who got a course free; sent once a day.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createDailyReportService, lastDue } from '../src/services/daily-report.service.js';
import { User, StaffMember, LearnerProfile, LearnerEnrollment, LearnerSubscription, OnlinePayment, Counter, Ambassador, LearnerProgress } from '../src/models/index.js';

let mongo, client, sent = [], fail = false, reports;
const mailer = { send: async (m) => { if (fail) throw new Error('mail server down'); sent.push(m); } };
const at = (s) => new Date(s + '+05:30'); // India time
const FROM = at('2026-12-23T21:00:00'), TO = at('2026-12-24T21:00:00'), IN = at('2026-12-24T11:00:00'), OLD = at('2026-12-20T11:00:00');

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'daily_test'));
  await Counter.init(); await LearnerEnrollment.init();
  reports = createDailyReportService({ config: readConfig({ DAILY_REPORT_EMAIL: 'boss@example.test' }), mailer });
  const user = async (name, createdAt = OLD) => (await User.create({ email: name + '@example.test', fullName: name, createdAt }))._id;
  const pay = (o) => OnlinePayment.create({ status: 'paid', completedAt: IN, createdAt: IN, paymentMode: 'UPI', ...o });
  const enrol = (userId, courseNumber, o) => LearnerEnrollment.create({ userId, courseNumber, createdAt: IN, ...o });
  const asha = await user('asha'), ben = await user('ben'), cara = await user('cara'), dev = await user('dev', IN), boss = await user('boss', IN), old = await user('old'), late = await user('late');
  await StaffMember.create({ userId: boss, role: 'admin' });
  const amb = await Ambassador.create({ ambassadorType: 'faculty', fullName: 'Prof P', email: 'prof@example.test', referralCode: 'FA-ABC234', status: 'active' });
  await User.updateOne({ _id: dev }, { $set: { referredBy: amb._id } });
  await LearnerProfile.create({ userId: asha, email: 'asha@example.test', fullName: 'Asha <Kumar>', phone: '9876543210', college: 'Anna University', address: '1 Main Street', city: 'Chennai', state: 'Tamil Nadu', pinCode: '600001' });
  await pay({ orderNumber: 'O1', purpose: 'course', userId: asha, email: 'asha@example.test', courseTitle: 'Cyber Security', amount: 4999, trackingId: 'T1' });
  await enrol(asha, 5, { courseTitle: 'Cyber Security', amountPaid: 4999, invoiceNumber: 'ING/1' });
  await pay({ orderNumber: 'O2', purpose: 'package', userId: ben, email: 'ben@example.test', packageCode: 'gold', amount: 8999, listPrice: 9999 });
  await LearnerSubscription.create({ userId: ben, orderNumber: 'O2', packageName: 'Gold', invoiceNumber: 'ING/2' });
  for (const n of [7, 8]) await enrol(ben, n, { courseTitle: 'Course ' + n, amountPaid: 8999, packageName: 'Gold', invoiceNumber: 'ING/2' });
  await enrol(cara, 9, { courseTitle: 'Python', amountPaid: 0, paymentMethod: 'Free course' });
  await enrol(await user('given'), 9, { courseTitle: 'Python', amountPaid: 0, paymentMethod: 'Free access (Admin)' }); // listed, not counted
  await enrol(late, 7, { courseTitle: 'Course 7', amountPaid: 2499, packageName: 'Silver' }); // opened today with a package bought before
  await enrol(boss, 9, { courseTitle: 'Python', amountPaid: 0 });
  // paid on the Fee Payment form for a student who has no account yet, by somebody else's account
  await pay({ orderNumber: 'O3', purpose: 'registration', userId: old, email: 'New@example.test', courseTitle: 'IoT', amount: 2500, registrationName: 'Nila', registrationPhone: '9000000001', registrationCollege: 'PSG' });
  // not in this period, or not paid
  await pay({ orderNumber: 'O4', purpose: 'course', userId: old, email: 'old@example.test', amount: 111, completedAt: TO });
  await OnlinePayment.create({ orderNumber: 'O5', purpose: 'course', status: 'initiated', userId: dev, email: 'dev@example.test', amount: 222, createdAt: IN });
});
after(async () => { client && (await client.close()); mongo && (await mongo.stop()); });

test('the last 9 PM in India', () => {
  assert.equal(+lastDue(at('2026-12-24T21:00:00')), +TO);
  assert.equal(+lastDue(at('2026-12-24T20:59:59')), +FROM);
  assert.equal(+lastDue(at('2026-12-25T00:30:00')), +TO);
});

test('the report: totals, highest payment first, every detail, free and registered-only students', async () => {
  const r = await reports.build(FROM, TO);
  assert.deepEqual(r.counts, { enrolled: 5, package: 1, course: 2, before: 1, free: 1, registeredOnly: 1, total: 16498, allTime: 5, packageTotal: 8999, courseTotal: 7499 });
  assert.equal(r.subject, 'Daily report 24 Dec 2026: 5 enrolled, ₹16,498 paid, 1 free');
  assert.deepEqual([...r.text.matchAll(/^\d+\. (.*)$/gm)].map((m) => m[1]), ['ben: Package · Gold, ₹8,999', 'Asha <Kumar>: Course payment, ₹4,999', 'Nila: Course payment, ₹2,500',
    ...['cara: Free', 'late: Paid earlier · Silver package'], 'given: Free access from Admin (not counted)', 'dev: Registered only, nothing paid']);
  assert.match(r.text, /Courses: Course 7, Course 8\n.*₹8,999 \(price ₹9,999\) · Gold package · UPI/);
  assert.match(r.text, /asha@example\.test\n.*9876543210\n.*Anna University\n.*1 Main Street, Chennai, Tamil Nadu, 600001\n.*Cyber Security\n.*order O1 · CCAvenue ref T1\n.*ING\/1/);
  assert.match(r.text, /new@example\.test\n.*9000000001\n.*PSG[\s\S]*No account/);
  assert.doesNotMatch(r.text, /boss|₹111|₹222/);
  assert.match(r.text, /dev: Registered only[\s\S]*Joined through: Prof P \(faculty ambassador\)/);
  assert.match(r.html, /Asha &lt;Kumar&gt;/); assert.doesNotMatch(r.html, /<Kumar>/);
  assert.match((await reports.build(at('2025-01-01T21:00:00'), at('2025-01-02T21:00:00'))).text, /No enrolments, payments or new registrations/);
});

test('total enrolled so far, and who referred the new students', async (t) => {
  const eva = (await User.create({ email: 'eva@example.test', createdAt: OLD }))._id; // enrolled long ago, still in the old list
  await LearnerProgress.create({ userId: eva, enrollments: [{ courseNumber: 1 }] });
  const ben = { email: 'ben@example.test' }, prof = await Ambassador.findOne({ email: 'prof@example.test' });
  assert.doesNotMatch((await reports.build(FROM, TO)).text, /Referred by ambassadors/, 'the only member registered without a course');
  await User.updateOne(ben, { $set: { referredBy: prof._id } });
  t.after(() => Promise.all([LearnerProgress.deleteMany({ userId: eva }), User.deleteOne({ _id: eva }), User.updateOne(ben, { $unset: { referredBy: 1 } })]));
  const r = await reports.build(FROM, TO);
  assert.match(r.text, /New students enrolled: 5\nTotal students enrolled so far: 6/);
  assert.match(r.text, /Referred by ambassadors\nProf P: 1 enrolled, ₹8,999 \(ben\)/); assert.match(r.html, /Referred by ambassadors/);
  assert.doesNotMatch(r.text, /undefined|follow/i);
});

test('an account deleted after paying: its payment and course are still one student', async () => {
  const gone = (await User.create({ email: 'gone@example.test', createdAt: OLD }))._id, day = at('2026-11-05T10:00:00');
  await OnlinePayment.create({ orderNumber: 'O9', purpose: 'course', status: 'paid', userId: gone, email: 'gone@example.test', courseTitle: 'VR', amount: 10, completedAt: day });
  await LearnerEnrollment.create({ userId: gone, courseNumber: 3, courseTitle: 'VR', amountPaid: 10, createdAt: day });
  await User.deleteOne({ _id: gone });
  const r = await reports.build(at('2026-11-04T21:00:00'), at('2026-11-05T21:00:00'));
  assert.deepEqual([r.counts.enrolled, r.counts.course, r.counts.total], [1, 1, 10]);
  assert.match(r.text, /gone@example\.test/);
});

test('sent once at 9 PM; a failed or missed day is sent later', async () => {
  assert.equal(await reports.runIfDue(at('2026-12-24T10:00:00')), 'first');
  assert.equal(await reports.runIfDue(at('2026-12-24T20:59:00')), 'not-due');
  assert.equal(sent.length, 0);
  fail = true; await assert.rejects(reports.runIfDue(at('2026-12-24T21:00:10')), /mail server down/); fail = false;
  const both = await Promise.all([reports.runIfDue(at('2026-12-24T21:05:00')), reports.runIfDue(at('2026-12-24T21:05:00'))]);
  assert.equal(both.filter((x) => x === 'sent').length, 1, 'two servers: one email');
  assert.equal(await reports.runIfDue(at('2026-12-24T22:00:00')), 'not-due');
  assert.equal(sent.length, 1); assert.equal(sent[0].to, 'boss@example.test'); assert.match(sent[0].subject, /5 enrolled/);
  // off on the 25th: the next one covers both days
  assert.equal(await reports.runIfDue(at('2026-12-26T21:01:00')), 'sent');
  assert.match(sent[1].text, /24 Dec, 9:00 pm to 26 Dec, 9:00 pm/); assert.match(sent[1].text, /₹111/);
});

test('who gets it', () => {
  assert.equal(readConfig({}).dailyReportTo, 'noreply@ingageedutech.com, sriharsha@myingage.com');
  assert.equal(readConfig({ DAILY_REPORT_EMAIL: 'a@x.in' }).dailyReportTo, 'a@x.in');
  assert.equal(readConfig({ DAILY_REPORT_EMAIL: 'none' }).dailyReportTo, '');
});
