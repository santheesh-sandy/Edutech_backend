// Admin → Students / Users → Delete: the learner is erased from the database, not only from the list.
// For every email of a deleted student or user record, its sign-in account and everything stored for it goes:
//   users, loginSessions, accountEmailLinks                         the account and its sign-ins
//   learnerProfiles, learnerProgress (+ its parts), learnerResumes   profile, progress, resume (and the resume file in GridFS)
//   learnerEnrollments, learnerModuleProgress, learnerQuizResults, learnerCertificates   courses and results
//   learnerQuestions, learnerJobApplications, learnerSubscriptions  questions to the mentor, job applications, packages
//   skillAssessments, skillAssessmentScores / Answers / Attempts    the skill assessment
//   registrationsAndStudents                                        the other student / user rows with the same email
// Kept on purpose: payments (ccavenuePayments, upiQrPayments, paymentErrors, receipts), which are the business's
// accounts and invoices, and registrations from the public form (Admin → Registrations deletes those).
// Never erased here: staff accounts (Admin → Staff) and the account of the admin who is deleting.
import {
  User, LoginSession, EmailLink, StaffMember, LearnerProfile, LearnerProgress, LearnerQuestion, CareerHubRecord,
  LearnerQuizResult, LearnerCertificate, LearnerResume, LearnerJobApplication, LearnerSubscription,
  SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt,
} from '../models/index.js';
import { removeProgressParts } from '../models/learner-progress-parts.js';
import { removeEnrollments } from '../models/learner-enrollments.js';
import { bucket } from '../config/database.js';

export const ACCOUNT_KINDS = ['student', 'user'];
const lc = (s) => String(s || '').trim().toLowerCase();

// emails → { erased: [emails], kept: [staff emails not erased] }
export async function eraseAccounts(emails, { byUserId } = {}) {
  const list = [...new Set(emails.map(lc).filter(Boolean))];
  if (!list.length) return { erased: [], kept: [] };
  const users = await User.find({ email: { $in: list } }, { _id: 1, email: 1 }).lean();
  const staff = new Set((await StaffMember.find({ userId: { $in: users.map((u) => u._id) } }, { userId: 1 }).lean()).map((s) => String(s.userId)));
  const keep = (u) => staff.has(String(u._id)) || (byUserId && String(u._id) === String(byUserId));
  const gone = users.filter((u) => !keep(u)), ids = gone.map((u) => u._id), by = { userId: { $in: ids } };
  const kept = users.filter(keep).map((u) => lc(u.email));
  const erased = list.filter((e) => !kept.includes(e));
  if (ids.length) {
    await Promise.all([
      LoginSession.deleteMany(by), EmailLink.deleteMany(by), LearnerProfile.deleteMany(by), LearnerProgress.deleteMany(by),
      removeProgressParts(ids), removeEnrollments(ids),
      LearnerQuizResult.deleteMany(by), LearnerCertificate.deleteMany(by), LearnerResume.deleteMany(by),
      LearnerQuestion.deleteMany(by), LearnerJobApplication.deleteMany(by), LearnerSubscription.deleteMany(by),
      SkillAssessment.deleteMany(by), SkillAssessmentScore.deleteMany(by), SkillAssessmentAnswer.deleteMany(by), SkillAssessmentAttempt.deleteMany(by),
      removeResumeFiles(ids),
    ]);
    await User.deleteMany({ _id: { $in: ids } });
  }
  // the student / user rows of these emails (a staff member keeps their rows too)
  if (erased.length) await CareerHubRecord.deleteMany({ recordType: { $in: ACCOUNT_KINDS }, email: { $in: erased } });
  return { erased, kept };
}

// resume files are stored as "<userId>/resume.<ext>" in GridFS "resumeFiles"
async function removeResumeFiles(ids) {
  let b;
  try { b = bucket('resumes'); } catch { return; }
  for (const id of ids) {
    for (const f of await b.find({ filename: { $regex: '^' + String(id) + '/' } }).toArray()) await b.delete(f._id);
  }
}
