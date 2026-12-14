// Staff-only views of what is kept in MongoDB, for the portal's Admin dashboard:
//   paymentErrors()      payment problems (collection paymentErrors), newest first
//   learnerDetail(email) one learner's enrolments with module progress, MCQ answers and certificates
import { User, PaymentError, LearnerEnrollment, LearnerModuleProgress, LearnerQuizResult, LearnerCertificate } from '../models/index.js';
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
    const user = await User.collection.findOne({ email: e }, { projection: { email: 1, fullName: 1 } });
    if (!user) throw new ApiError(404, 'No learner with this email', 'not_found');
    const userId = user._id;
    const [enrolled, modules, quizzes, certificates] = await Promise.all([
      enrollmentDocsOf(userId),
      LearnerModuleProgress.collection.find({ userId }).sort({ courseNumber: 1, moduleNumber: 1 }).toArray(),
      LearnerQuizResult.collection.find({ userId }).sort({ courseNumber: 1, moduleNumber: 1 }).toArray(),
      LearnerCertificate.collection.find({ userId }).sort({ courseNumber: 1 }).toArray(),
    ]);
    const isMoved = await LearnerEnrollment.exists({ userId });
    return {
      learner: { userId: String(userId), email: user.email, fullName: user.fullName || '' },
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
