// College Registration form (POST /api/college-registrations, public): every field is checked here, the answer is
// saved in "collegeRegistrations", a Career Hub record (recordType college) is added so Admin → College registrations
// shows it, and staff get an email (FORM_NOTIFY_EMAIL). The same college sending the same form again within 10 minutes
// (a double click, a reload) gets its first registration back instead of a second one.
import { createHash, randomUUID } from 'node:crypto';
import { CareerHubRecord, RateLimit, nextNumber } from '../models/index.js';
import { CollegeRegistration, INSTITUTION_TYPES, STUDENT_COUNTS, TRAINING_INTERESTS } from '../models/college-registration.model.js';
import { ApiError } from '../utils/api-error.js';
import { okEmail } from '../utils/helpers.js';

const text = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const NAME = /^[\p{L}\p{M}][\p{L}\p{M}0-9 .,'&()/-]*$/u;
// Indian mobile number: 10 digits starting 6–9, with or without +91 / 91 / 0 in front
export function mobileOf(v) {
  const digits = String(v ?? '').replace(/[\s()-]/g, '');
  const m = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(digits);
  return m ? '+91' + m[1] : null;
}

export function createCollegeRegistrationService({ config, mailer }) {
  async function limit(ip) {
    const key = 'college:' + createHash('sha256').update(String(ip || '?')).digest('hex').slice(0, 32);
    const doc = await RateLimit.findOneAndUpdate({ key }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + 600e3) } }, { upsert: true, returnDocument: 'after', lean: true });
    if (doc.expiresAt < new Date()) { await RateLimit.deleteOne({ key }); return; }
    if (doc.count > (config.formRateLimit || 30)) throw new ApiError(429, 'Too many registrations from this connection. Please try again in a few minutes.', 'rate_limited');
  }

  // body → clean fields, or 400 with every problem: { fields: { collegeName: 'Please enter …' } }
  function check(b) {
    const f = {
      collegeName: text(b.collegeName, 200), collegeEmail: text(b.collegeEmail, 254).toLowerCase(), contactPersonName: text(b.contactPersonName, 120),
      mobileNumber: mobileOf(b.mobileNumber), institutionType: text(b.institutionType, 80), studentCount: text(b.studentCount, 40),
      trainingInterest: text(b.trainingInterest, 80), termsAccepted: b.termsAccepted === true,
    };
    const bad = {};
    if (f.collegeName.length < 3 || !NAME.test(f.collegeName)) bad.collegeName = 'Please enter the full name of your college.';
    if (!okEmail(f.collegeEmail)) bad.collegeEmail = 'Please enter a valid email address for the college.';
    if (f.contactPersonName.length < 2 || !NAME.test(f.contactPersonName)) bad.contactPersonName = 'Please enter the contact person\'s name.';
    if (!f.mobileNumber) bad.mobileNumber = 'Please enter a 10-digit mobile number, like 98765 43210.';
    if (!INSTITUTION_TYPES.includes(f.institutionType)) bad.institutionType = 'Please choose the type of institution.';
    if (!STUDENT_COUNTS.includes(f.studentCount)) bad.studentCount = 'Please choose the number of students.';
    if (!TRAINING_INTERESTS.includes(f.trainingInterest)) bad.trainingInterest = 'Please choose a course or training interest.';
    if (!f.termsAccepted) bad.termsAccepted = 'Please agree to the Terms & Conditions and Privacy Policy.';
    if (Object.keys(bad).length) { const e = new ApiError(400, Object.values(bad)[0], 'invalid_fields'); e.details = { fields: bad }; throw e; }
    return f;
  }
  const view = (d) => ({ registrationNumber: d.registrationNumber, collegeName: d.collegeName, contactPersonName: d.contactPersonName,
    collegeEmail: d.collegeEmail, mobileNumber: d.mobileNumber, trainingInterest: d.trainingInterest, createdAt: d.createdAt });

  async function register(body, { ip, pageUrl } = {}) {
    const f = check(body || {});
    await limit(ip);
    const again = await CollegeRegistration.findOne({ collegeEmail: f.collegeEmail, collegeName: f.collegeName, createdAt: { $gt: new Date(Date.now() - 600e3) } }).lean();
    if (again) return { ...view(again), repeated: true };
    const now = new Date();
    const registrationNumber = `CR-${now.getFullYear()}-${String(await nextNumber('collegeRegistration')).padStart(5, '0')}`;
    const recordId = randomUUID();
    const d = await CollegeRegistration.create({ ...f, registrationNumber, termsAcceptedAt: now, careerHubRecordId: recordId, pageUrl: text(pageUrl, 300), createdAt: now, updatedAt: now });
    // Admin → College registrations (the fields that list shows)
    await CareerHubRecord.create({ recordId, recordType: 'college', status: 'pending', email: f.collegeEmail, isDeleted: false, createdAt: now, updatedAt: now,
      details: { college: f.collegeName, rep: f.contactPersonName, email: f.collegeEmail, phone: f.mobileNumber, institutionType: f.institutionType, students: f.studentCount,
        interest: f.trainingInterest, registrationNumber, source: 'College registration form', submittedAt: now.toISOString() } });
    if (config.formNotifyTo && mailer) {
      mailer.send({ to: config.formNotifyTo, replyTo: f.collegeEmail, subject: `[Website] College registration ${registrationNumber}: ${f.collegeName}`,
        text: [`College: ${f.collegeName}`, `Type: ${f.institutionType}`, `Contact: ${f.contactPersonName}`, `Email: ${f.collegeEmail}`, `Mobile: ${f.mobileNumber}`,
          `Students: ${f.studentCount}`, `Interest: ${f.trainingInterest}`, '', 'Admin → College registrations lists it.'].join('\n') })
        .catch((e) => console.error('college registration email failed:', e.message));
    }
    return view(d.toObject());
  }
  const options = () => ({ institutionTypes: INSTITUTION_TYPES, studentCounts: STUDENT_COUNTS, trainingInterests: TRAINING_INTERESTS });
  return { register, options, check };
}
