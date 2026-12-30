// Staff-only views of what is kept in MongoDB, for the portal's Admin dashboard:
//   paymentErrors()      payment problems (collection paymentErrors), newest first
//   learnerDetail(email) one learner's details (contact, college, education, package, what they paid on the Fee Payment form),
//                        enrolments with module progress, MCQ answers and certificates
//   newForms(since)      college registrations and mentor questions sent after that time, newest first (Admin asks once a minute)
//   setLearnerStatus()   Admin → Applications (status of one application) and Admin → Practical tasks (Mark reviewed)
import { ObjectId } from '../utils/ids.js';
import { User, PaymentError, LearnerEnrollment, LearnerModuleProgress, LearnerQuizResult, LearnerCertificate,
  LearnerProfile, LearnerProgress, LearnerJobApplication, SkillAssessment, StudentRecord, OnlinePayment, LearnerSubscription, CollegeRegistration, LearnerQuestion } from '../models/index.js';
import { enrollmentDocsOf } from '../models/learner-enrollments.js';
import { fromFlat } from '../models/flat-fields.js';
import { ApiError } from '../utils/api-error.js';

const pick = (d, keys) => Object.fromEntries(keys.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));

export const APPLICATION_STATUS = ['Applied', 'Shortlisted', 'Interview', 'Selected', 'Not selected'];

export function createAdminReportService() {
  // { email, jobIndex, status } or { email, taskStatus: 'Reviewed' }
  async function setLearnerStatus(b = {}) {
    const user = await User.collection.findOne({ email: String(b.email || '').trim().toLowerCase() }, { projection: { _id: 1 } });
    if (!user) throw new ApiError(404, 'No learner with this email', 'not_found');
    const userId = user._id, updatedAt = new Date();
    if (b.taskStatus !== undefined) {
      if (b.taskStatus !== 'Reviewed') throw new ApiError(400, 'Unknown task status', 'bad_request');
      const r = await LearnerProgress.collection.updateOne({ userId, 'lmsData.practicalTask': { $type: 'object' } }, { $set: { 'lmsData.practicalTask.status': 'Reviewed', updatedAt } });
      if (!r.matchedCount) throw new ApiError(404, 'This learner has not submitted a practical task', 'not_found');
      return { ok: true };
    }
    if (!APPLICATION_STATUS.includes(b.status) || !Number.isInteger(b.jobIndex)) throw new ApiError(400, 'Choose the application and its status', 'bad_request');
    const r = await LearnerJobApplication.collection.updateOne({ userId, jobIndex: b.jobIndex, isApplied: { $ne: false } }, { $set: { status: b.status, updatedAt } });
    if (!r.matchedCount) throw new ApiError(404, 'This application is no longer there', 'not_found');
    return { ok: true };
  }

  async function paymentErrors({ days, limit, source } = {}) {
    const n = Math.min(500, Math.max(1, parseInt(limit, 10) || 200));
    const since = new Date(Date.now() - Math.min(366, Math.max(1, parseInt(days, 10) || 90)) * 864e5);
    const q = { createdAt: { $gte: since } };
    if (source === 'server' || source === 'browser') q.source = source;
    const rows = await PaymentError.collection.find(q).sort({ createdAt: -1 }).limit(n).toArray();
    const count = await PaymentError.collection.countDocuments(q);
    return { data: rows.map(({ expiresAt, ...r }) => ({ ...r, id: String(r._id), _id: undefined })), total: count };
  }

  async function newForms({ since } = {}) {
    const from = new Date(String(since || ''));
    if (Number.isNaN(+from)) throw new ApiError(400, 'since must be a date', 'bad_request');
    const [colleges, questions] = await Promise.all([
      CollegeRegistration.find({ createdAt: { $gt: from } }, { collegeName: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(20).lean(),
      LearnerQuestion.find({ askedAt: { $gt: from } }, { question: 1, askedAt: 1 }).sort({ askedAt: -1 }).limit(20).lean(),
    ]);
    return { data: [
      ...colleges.map((c) => ({ kind: 'college', text: String(c.collegeName || '').slice(0, 60), sentAt: c.createdAt })),
      ...questions.map((q) => ({ kind: 'question', text: String(q.question || '').slice(0, 60), sentAt: q.askedAt })),
    ].sort((a, b) => b.sentAt - a.sentAt) };
  }

  async function learnerDetail(email) {
    const e = String(email || '').trim().toLowerCase();
    if (!e || e.length > 200) throw new ApiError(400, 'Give the learner\'s email', 'bad_request');
    const user = await User.collection.findOne({ email: e }, { projection: { email: 1, fullName: 1, phone: 1, signInMethod: 1, createdAt: 1, lastSignInAt: 1 } });
    // a student who paid or was added by staff and has not made an account yet: only their record and payments
    const student = await StudentRecord.findOne({ email: e }).lean();
    if (!user && !student) throw new ApiError(404, 'No learner with this email', 'not_found');
    const userId = user ? user._id : new ObjectId(); // no account: matches nothing
    const [enrolled, modules, quizzes, certificates] = await Promise.all([
      enrollmentDocsOf(userId),
      LearnerModuleProgress.collection.find({ userId }).sort({ courseNumber: 1, moduleNumber: 1 }).toArray(),
      LearnerQuizResult.collection.find({ userId }).sort({ courseNumber: 1, moduleNumber: 1 }).toArray(),
      LearnerCertificate.collection.find({ userId }).sort({ courseNumber: 1 }).toArray(),
    ]);
    const isMoved = await LearnerEnrollment.exists({ userId });
    // the details the learner gave anywhere: profile, skill assessment, Fee Payment / registration forms 
    const [profile, assessment, orders, subs] = await Promise.all([
      LearnerProfile.collection.findOne({ userId }, { projection: { resumeDetails: 0 } }),
      SkillAssessment.collection.findOne({ $or: [{ userId }, { email: e }] }, { sort: { createdAt: -1 } }),
      OnlinePayment.find({ email: e, purpose: 'registration', status: 'paid' }).sort({ createdAt: -1 }).limit(20).lean(),
      LearnerSubscription.collection.find({ $or: [{ userId }, { email: e }] }).sort({ createdAt: -1 }).limit(10).toArray(),
    ]);
    const P = profile || {}, A = assessment || {}, R = orders.map((o) => fromFlat('registration', o)), S = student || {}, U = user || {};
    const first = (...v) => { for (const x of v) if (x != null && String(x).trim() !== '') return String(x).trim(); return ''; };
    const fromForms = (k) => first(...R.map((r) => r[k]));
    return {
      learner: { userId: user ? String(userId) : null, email: e, fullName: U.fullName || S.fullName || '', studentCode: S.studentCode || null },
      profile: {
        // what the learner saved on Profile comes first: it is the newest
        photo: /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(P.profilePhoto || '') ? P.profilePhoto : null,
        fullName: first(P.fullName, U.fullName, S.fullName, A.fullName, fromForms('name')),
        phone: first(P.phone, U.phone, S.phone, A.phone, fromForms('phone')),
        college: first(P.college, A.institution, S.college, fromForms('college')),
        qualification: first(A.qualification, P.education),
        passingYear: first(A.passingYear),
        stage: first(A.stage, P.currentSituation),
        goal: first(A.goal, P.careerGoal),
        gender: first(A.gender),
        education: first(P.education),
        currentSituation: first(P.currentSituation),
        hoursPerWeek: first(P.hoursPerWeek),
        resumeFileName: first(P.resumeFileName),
        updatedAt: P.updatedAt || null,
        address: first(P.address),
        city: first(P.city, A.city, S.city),
        state: first(P.state, A.state),
        pinCode: first(P.pinCode),
        signInMethod: user ? user.signInMethod || 'email' : null,
        joinedOn: U.createdAt || S.createdAt || null,
        lastSignInAt: U.lastSignInAt || null,
        mirpInterest: first(A.mirpInterest),
      },
      packages: subs.map((s) => pick(s, ['packageName', 'packageCode', 'status', 'price', 'amountPaid', 'creditApplied', 'couponCode', 'couponDiscount', 'invoiceNumber', 'paymentReference', 'orderNumber', 'paymentMethod', 'coursesUnlocked', 'chosenCourses', 'startsOn', 'endsOn', 'createdAt'])),
      // paid on the Fee Payment form, as they filled it in
      forms: orders.map((o) => ({ createdAt: o.completedAt || o.createdAt || null, isOpened: !!o.accessOpenedAt,
        details: { ...pick(fromFlat('registration', o), ['name', 'phone', 'college', 'course', 'coupon']), amount: o.amount, transactionId: o.trackingId || '', paymentMethod: o.paymentMode || '', orderNumber: o.orderNumber, invoiceNumber: o.invoiceNumber || '' } })),
      // false: enrolments are still in learnerProgress (npm run setup not run yet): no module progress worked out
      isLinked: !!isMoved,
      enrollments: enrolled.map((x) => ({
        enrollmentId: x._id ? String(x._id) : null,
        ...pick(x, ['courseNumber', 'courseTitle', 'status', 'progressPercent', 'enrolledOn', 'startedAt', 'completedAt', 'invoiceNumber', 'amountPaid', 'listPrice', 'couponCode', 'packageCode', 'packageName', 'transactionId', 'paymentMethod', 'createdAt', 'updatedAt']),
        lessonsCompleted: (x.completedLessons || []).length,
        modules: modules.filter((m) => x._id && String(m.enrollmentId) === String(x._id))
          .map((m) => pick(m, ['moduleNumber', 'moduleTitle', 'lessonsDone', 'lessonsTotal', 'hasQuiz', 'quizPassed', 'progressPercent', 'updatedAt'])),
      })),
      quizzes: quizzes.map((q) => ({
        ...pick(q, ['quizKey', 'courseNumber', 'moduleNumber', 'moduleTitle', 'isFinished', 'score', 'totalQuestions', 'attempts', 'isShuffled', 'updatedAt']),
        enrollmentId: q.enrollmentId ? String(q.enrollmentId) : null,
        questions: (q.questions || []).map((x) => pick(x, ['questionNumber', 'question', 'chosenAnswer', 'correctAnswer', 'isCorrect'])),
      })),
      certificates: certificates.map((c) => ({ ...pick(c, ['courseNumber', 'courseTitle', 'startedAt', 'completedAt', 'issuedOn']), enrollmentId: c.enrollmentId ? String(c.enrollmentId) : null })),
    };
  }
  return { setLearnerStatus, paymentErrors, newForms, learnerDetail };
}
