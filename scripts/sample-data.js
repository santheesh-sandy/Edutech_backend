// Sample data for testing the site with the backend (student + admin dashboards).
//   npm run sample            add it (safe to run again: existing sample records are replaced)
//   npm run sample -- --remove   take every sample record out again (do this before going live)
//
// Everything added is marked so it can be found and removed:
//   accounts   *@sample.ingage.test (password: Sample#2026)
//   records    order numbers / UPI references starting with "sample-" / "SAMPLE", questions 990001+, forms with a sample email
//   hackathons entries with isSample: true in row 999998 (the admin's own entries are kept)
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { createAuthService } from '../src/services/auth.service.js';
import { createMailer } from '../src/services/mail.service.js';
import {
  User, LoginSession, EmailLink, StaffMember, LearnerProfile, LearnerProgress, LearnerQuestion, Course, QrPayment, OnlinePayment,
  CareerHubRecord, WebsiteForm,
} from '../src/models/index.js';
import { removeProgressParts } from '../src/models/learner-progress-parts.js';
import { saveEnrollments, removeEnrollments } from '../src/models/learner-enrollments.js';

loadDotEnv();
const config = readConfig();
const REMOVE = process.argv.includes('--remove');
const DOMAIN = '@sample.ingage.test';
const PASSWORD = 'Sample#2026';
const HACKATHONS = 999998;
const day = (n) => new Date(Date.now() - n * 864e5);
const dmy = (d) => d.toLocaleDateString('en-IN');

const STUDENTS = [
  { email: 'priya' + DOMAIN, name: 'Priya Raman', phone: '9876543210', college: 'Madras Christian College', city: 'Chennai' },
  { email: 'arjun' + DOMAIN, name: 'Arjun Kumar', phone: '9123456780', college: 'PSG College of Technology', city: 'Coimbatore' },
  { email: 'meena' + DOMAIN, name: 'Meena Iyer', phone: '9988776655', college: 'Anna University', city: 'Madurai' },
];
const sampleEmail = { $regex: DOMAIN.replace(/\./g, '\\.') + '$' };

async function removeAll() {
  const ids = (await User.find({ email: sampleEmail }, { _id: 1 }).lean()).map((u) => u._id);
  const n = {};
  n.users = (await User.deleteMany({ _id: { $in: ids } })).deletedCount;
  await Promise.all([
    LoginSession.deleteMany({ userId: { $in: ids } }), EmailLink.deleteMany({ userId: { $in: ids } }), StaffMember.deleteMany({ userId: { $in: ids } }),
    LearnerProfile.deleteMany({ userId: { $in: ids } }), LearnerProgress.deleteMany({ userId: { $in: ids } }), removeProgressParts(ids), removeEnrollments(ids),
  ]);
  n.questions = (await LearnerQuestion.deleteMany({ $or: [{ userId: { $in: ids } }, { questionNumber: { $gte: 990001, $lte: 990999 } }] })).deletedCount;
  n.ccavenuePayments = (await OnlinePayment.deleteMany({ $or: [{ userId: { $in: ids } }, { orderNumber: /^sample-/ }] })).deletedCount;
  n.upiQrPayments = (await QrPayment.deleteMany({ $or: [{ userId: { $in: ids } }, { upiReference: /^SAMPLE/ }] })).deletedCount;
  n.forms = (await WebsiteForm.deleteMany({ email: sampleEmail })).deletedCount;
  n.careerHub = (await CareerHubRecord.deleteMany({ recordId: /^sample-/ })).deletedCount;
  const h = await Course.findOne({ courseNumber: HACKATHONS }).lean();
  if (h && Array.isArray(h.hackathons)) {
    const list = h.hackathons.filter((x) => !(x && x.isSample));
    n.hackathons = h.hackathons.length - list.length;
    if (list.length || !h.addedBySample) await Course.updateOne({ courseNumber: HACKATHONS }, { $set: { hackathons: list, updatedAt: new Date() } });
    else await Course.deleteOne({ courseNumber: HACKATHONS });
  }
  return n;
}

async function add() {
  const courses = (await Course.find({ courseNumber: { $lt: 900000 }, isDeleted: { $ne: true } }).sort({ courseNumber: 1 }).limit(6).lean())
    .map((c) => ({ id: c.courseNumber, title: c.title || 'Course ' + c.courseNumber }));
  if (courses.length < 3) throw new Error('Courses are missing: run "npm run setup" first.');
  const [c1, c2, c3] = courses;
  const fee = 499;

  // 1. student accounts (through the normal sign-up, so passwords are hashed the same way)
  const auth = createAuthService({ config, mailer: createMailer(config, () => {}) });
  const users = [];
  for (const s of STUDENTS) {
    await auth.signup({ email: s.email, password: PASSWORD, details: { fullName: s.name, phone: s.phone } }, 'sample-data', { anyPassword: true });
    const u = await User.findOneAndUpdate({ email: s.email }, { $set: { emailConfirmedAt: new Date() } }, { returnDocument: 'after' }).lean();
    users.push({ ...s, id: u._id });
    await LearnerProfile.updateOne({ userId: u._id }, { $set: { email: s.email, fullName: s.name, phone: s.phone, college: s.college, city: s.city, updatedAt: new Date() } }, { upsert: true });
  }
  const [priya, arjun, meena] = users;

  // 2. enrolments (Priya: 2 courses, Arjun: 1, Meena: none yet: her QR payment is waiting for the admin)
  const enr = (c, days, txn, pm) => ({ courseNumber: c.id, courseTitle: c.title, transactionId: txn, invoiceNumber: 'INV-S' + txn.slice(-4), enrolledOn: dmy(day(days)), amountPaid: fee, listPrice: fee, paymentMethod: pm, completedLessons: [] });
  const progress = async (u, enrollments) => {
    await LearnerProgress.updateOne({ userId: u.id }, { $set: { lmsData: {}, updatedAt: new Date() } }, { upsert: true });
    await saveEnrollments(u.id, enrollments);
  };
  await progress(priya, [enr(c1, 20, 'sample-ord-1001', 'Online'), enr(c2, 6, 'sample-ord-1002', 'UPI QR')]);
  await progress(arjun, [enr(c1, 12, 'sample-ord-1003', 'Online')]);
  await progress(meena, []);

  // 3. online payments (CCAvenue): paid, paid, failed
  const pay = (orderNumber, u, c, status, days, message) => ({
    orderNumber, purpose: 'course', userId: u.id, email: u.email, courseNumber: c.id, courseTitle: c.title, amount: fee, status,
    trackingId: status === 'paid' ? 'TRK' + orderNumber.slice(-4) : null, bankReference: null, paymentMode: 'UPI', gatewayMessage: message,
    createdAt: day(days), completedAt: day(days),
  });
  await OnlinePayment.insertMany([
    pay('sample-ord-1001', priya, c1, 'paid', 20, 'Success'),
    pay('sample-ord-1003', arjun, c1, 'paid', 12, 'Success'),
    pay('sample-ord-1004', arjun, c2, 'failed', 3, 'Transaction declined by bank'),
  ]);

  // 4. QR payments: one approved (Priya, course 2), one pending for the admin to check (Meena, course 3)
  await QrPayment.insertMany([
    { userId: priya.id, email: priya.email, courseNumber: c2.id, courseTitle: c2.title, amount: fee, upiReference: 'SAMPLE412345678901', status: 'approved', submittedAt: day(7), decidedBy: null, decidedAt: day(6), decisionNote: 'Sample data' },
    { userId: meena.id, email: meena.email, courseNumber: c3.id, courseTitle: c3.title, amount: fee, upiReference: 'SAMPLE498765432109', status: 'pending', submittedAt: day(1) },
  ]);

  // 5. learner questions: one answered, two waiting
  await LearnerQuestion.insertMany([
    { questionNumber: 990001, userId: priya.id, courseName: c1.title, question: 'What is the difference between a switch and a router?', askedFrom: 'lms', askedAt: day(16),
      answerText: 'A switch connects devices inside one network (by MAC address); a router connects different networks (by IP address).', answeredBy: null, answeredAt: day(15) },
    { questionNumber: 990002, userId: priya.id, courseName: c2.title, question: 'Which tool should I use for the first lab?', askedFrom: 'lms', askedAt: day(2) },
    { questionNumber: 990003, userId: arjun.id, courseName: c1.title, question: 'How do I subnet a /24 into four networks?', askedFrom: 'lms', askedAt: day(1) },
  ]);

  // 6. website forms (Admin → Applications / enquiries)
  const form = (formType, subject, u, answers, days, status = 'new') => ({ formType, subject, pageUrl: '/courses', name: u.name, email: u.email, phone: u.phone, answers, status, createdAt: day(days), updatedAt: day(days) });
  await WebsiteForm.insertMany([
    form('contact', 'Callback request: ' + meena.name, meena, { Name: meena.name, Phone: meena.phone, Course: c3.title, Request: 'Please call me about the course timings.' }, 1),
    form('course_enquiry', 'Notify me: ' + c3.title, arjun, { Email: arjun.email, Course: c3.title, Request: 'Notify me when it opens' }, 4),
    form('contact', 'Fee question', priya, { Name: priya.name, Message: 'Is there an EMI option for ₹499?' }, 9, 'contacted'),
  ]);

  // 7. hackathons (kept next to the admin's own entries)
  const h = await Course.findOne({ courseNumber: HACKATHONS }).lean();
  const own = (h && Array.isArray(h.hackathons) ? h.hackathons : []).filter((x) => !(x && x.isSample));
  const sample = [
    { title: 'InGage Cloud Build Sprint', date: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10), mode: 'Online', teamSize: '2–4 members', prizes: '₹25,000 + internship interviews', registrationLink: '', rules: 'Build a small cloud app in 48 hours. Judged on design, working demo and cost.', isSample: true },
    { title: 'Smart Campus IoT Challenge', date: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10), mode: 'Chennai campus', teamSize: '3–5 members', prizes: '₹15,000', registrationLink: '', rules: 'Use sensors and a dashboard to solve a campus problem.', isSample: true },
  ];
  await Course.updateOne({ courseNumber: HACKATHONS }, {
    $set: { listType: 'hackathons', hackathons: [...own, ...sample], isDeleted: false, updatedAt: new Date() },
    $setOnInsert: { addedBySample: true },
  }, { upsert: true });

  return { students: users.length, enrolments: 3, ccavenuePayments: 3, upiQrPayments: 2, questions: 3, forms: 3, hackathons: sample.length, courses: [c1, c2, c3].map((c) => c.id + ' ' + c.title) };
}

const { client } = await connect(process.env.MONGODB_URI, config.dbName);
try {
  const removed = await removeAll();
  if (REMOVE) {
    console.log('Sample data removed from database "' + config.dbName + '":', removed);
  } else {
    const r = await add();
    console.log('Sample data added to database "' + config.dbName + '":', r);
    console.log('\nSample student log-ins (password ' + PASSWORD + '):\n  ' + STUDENTS.map((s) => s.email).join('\n  '));
    console.log('\nRemove it before going live:  npm run sample -- --remove');
  }
} finally {
  await (client && client.close ? client.close() : null);
}
process.exit(0);
