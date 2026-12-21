// Staff-only views of what is kept in MongoDB, for the portal's Admin dashboard:
//   paymentErrors()      payment problems (collection paymentErrors), newest first
//   learnerDetail(email) one learner's details (contact, college, education, package, the registration forms they sent),
//                        enrolments with module progress, MCQ answers and certificates
import { User, PaymentError, LearnerEnrollment, LearnerModuleProgress, LearnerQuizResult, LearnerCertificate,
  LearnerProfile, SkillAssessment, CareerHubRecord, LearnerSubscription } from '../models/index.js';
import { enrollmentDocsOf } from '../models/learner-enrollments.js';
import { ApiError } from '../utils/api-error.js';

const pick = (d, keys) => Object.fromEntries(keys.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));

export function createAdminReportService() {
  async function paymentErrors({ days, limit, source } = {}) {
    const n = Math.min(500, Math.max(1, parseInt(limit, 10) || 200));
    const since = new Date(Date.now() - Math.min(366, Math.max(1, parseInt(days, 10) || 90)) * 864e5);
    const q = { createdAt: { $gte: since } };
    if (source === 'server' || source === 'browser') q.source = source;
    const rows = await PaymentError.collection.find(q).sort({ createdAt: -1 }).limit(n).toArray();
    const count = await PaymentError.collection.countDocuments(q);
    return { data: rows.map(({ expiresAt, ...r }) => ({ ...r, id: String(r._id), _id: undefined })), total: count };
  }

  async function learnerDetail(email) {
    const e = String(email || '').trim().toLowerCase();
    if (!e || e.length > 200) throw new ApiError(400, 'Give the learner\'s email', 'bad_request');
    const user = await User.collection.findOne({ email: e }, { projection: { email: 1, fullName: 1, phone: 1, signInMethod: 1, createdAt: 1, lastSignInAt: 1 } });
    if (!user) throw new ApiError(404, 'No learner with this email', 'not_found');
    const userId = user._id;
    const [enrolled, modules, quizzes, certificates] = await Promise.all([
      enrollmentDocsOf(userId),
      LearnerModuleProgress.collection.find({ userId }).sort({ courseNumber: 1, moduleNumber: 1 }).toArray(),
      LearnerQuizResult.collection.find({ userId }).sort({ courseNumber: 1, moduleNumber: 1 }).toArray(),
      LearnerCertificate.collection.find({ userId }).sort({ courseNumber: 1 }).toArray(),
    ]);
    const isMoved = await LearnerEnrollment.exists({ userId });
    // the details the learner gave anywhere: profile, skill assessment, Fee Payment / registration forms (Career Hub)
    const [profile, assessment, records, subs] = await Promise.all([
      LearnerProfile.collection.findOne({ userId }, { projection: { resumeDetails: 0, profilePhoto: 0 } }),
      SkillAssessment.collection.findOne({ $or: [{ userId }, { email: e }] }, { sort: { createdAt: -1 } }),
      CareerHubRecord.collection.find({ email: e, isDeleted: { $ne: true }, recordType: { $in: ['registration', 'student', 'user'] } }).sort({ createdAt: -1 }).limit(20).toArray(),
      LearnerSubscription.collection.find({ $or: [{ userId }, { email: e }] }).sort({ createdAt: -1 }).limit(10).toArray(),
    ]);
    const P = profile || {}, A = assessment || {}, R = records.map((r) => r.details || {});
    const first = (...v) => { for (const x of v) if (x != null && String(x).trim() !== '') return String(x).trim(); return ''; };
    const fromForms = (k) => first(...R.map((r) => r[k]));
    return {
      learner: { userId: String(userId), email: user.email, fullName: user.fullName || '' },
      profile: {
        fullName: first(user.fullName, P.fullName, A.fullName, fromForms('name')),
        phone: first(user.phone, P.phone, A.phone, fromForms('phone')),
        college: first(P.college, A.institution, fromForms('college')),
        qualification: first(A.qualification, P.education),
        passingYear: first(A.passingYear),
        stage: first(A.stage, P.currentSituation),
        goal: first(A.goal, P.careerGoal),
        gender: first(A.gender),
        address: first(P.address),
        city: first(P.city, A.city, fromForms('city')),
        state: first(P.state, A.state),
        pinCode: first(P.pinCode),
        signInMethod: user.signInMethod || 'email',
        joinedOn: user.createdAt || null,
        lastSignInAt: user.lastSignInAt || null,
        mirpInterest: first(A.mirpInterest),
      },
      packages: subs.map((s) => pick(s, ['packageName', 'packageCode', 'status', 'amountPaid', 'paymentMethod', 'chosenCourses', 'startsOn', 'endsOn', 'createdAt'])),
      // what they filled in on the registration / Fee Payment forms, as sent
      forms: records.map((r) => ({ type: r.recordType, status: r.status || '', createdAt: r.createdAt || null,
        details: pick(r.details || {}, ['name', 'phone', 'college', 'course', 'comp', 'package', 'amount', 'paid', 'txn', 'utr', 'gateway', 'method', 'coupon', 'city', 'origin', 'code']) })),
      // false: enrolments are still in learnerProgress (npm run setup not run yet): no module progress worked out
      isLinked: !!isMoved,
      enrollments: enrolled.map((x) => ({
        enrollmentId: x._id ? String(x._id) : null,
        ...pick(x, ['courseNumber', 'courseTitle', 'status', 'progressPercent', 'enrolledOn', 'startedAt', 'completedAt', 'invoiceNumber', 'amountPaid', 'paymentMethod', 'createdAt', 'updatedAt']),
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
  return { paymentErrors, learnerDetail };
}
