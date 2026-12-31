// All Mongoose models, one file per MongoDB collection (see backend/STRUCTURE.md for the full name mapping).
// Import from here: import { User, OnlinePayment } from '../models/index.js'
import { User } from './user.model.js';
import { LoginSession } from './login-session.model.js';
import { EmailLink } from './email-link.model.js';
import { StaffMember, STAFF_ROLES } from './staff-member.model.js';
import { LearnerProfile } from './learner-profile.model.js';
import { LearnerProgress } from './learner-progress.model.js';
import { LearnerQuestion } from './learner-question.model.js';
import { Course } from './course.model.js';
import { OnlinePayment } from './online-payment.model.js';
import { StudentRecord, nextStudentCode, useStudentCode } from './student-record.model.js';
import { CourseBatch } from './course-batch.model.js';
import { WebsiteForm } from './website-form.model.js';
import { RateLimit } from './rate-limit.model.js';
import { Counter } from './counter.model.js';
import { CourseModule } from './course-module.model.js';
import { CourseLesson } from './course-lesson.model.js';
import { CourseQuizQuestion } from './course-quiz-question.model.js';
import { CourseModuleMaterial } from './course-module-material.model.js';
import { CourseCapstone } from './course-capstone.model.js';
import { JobOpening } from './job-opening.model.js';
import { LiveJob } from './live-job.model.js';
import { Hackathon } from './hackathon.model.js';
import { SearchEntry } from './search-entry.model.js';
import { Coupon, findCoupon } from './coupon.model.js';
import { SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt } from './skill-assessment.model.js';
import { SubscriptionPackage, STANDARD_PACKAGES, PACKAGE_PRICING_VERSION, PACKAGE_FEATURES } from './subscription-package.model.js';
import { LearnerSubscription } from './learner-subscription.model.js';
import { LearnerQuizResult } from './learner-quiz-result.model.js';
import { LearnerResume } from './learner-resume.model.js';
import { LearnerJobApplication } from './learner-job-application.model.js';
import { LearnerCertificate } from './learner-certificate.model.js';
import { PaymentError } from './payment-error.model.js';
import { BuiltInQuizQuestion } from './built-in-quiz-question.model.js';
import { CourseMediaFile } from './course-media-file.model.js';
import { LearnerEnrollment } from './learner-enrollment.model.js';
import { LearnerModuleProgress } from './learner-module-progress.model.js';
import { CollegeRegistration } from './college-registration.model.js';
import { Ambassador, AMBASSADOR_TYPES, AMBASSADOR_STATUSES } from './ambassador.model.js';
import { CompanyOpening, EMPLOYMENT_TYPES } from './company-opening.model.js';
import { TABLES } from './tables.js';

export {
  Ambassador, AMBASSADOR_TYPES, AMBASSADOR_STATUSES, User, LoginSession, EmailLink, StaffMember, STAFF_ROLES, LearnerProfile, LearnerProgress, LearnerQuestion, Course,
  OnlinePayment, StudentRecord, nextStudentCode, useStudentCode, CourseBatch, WebsiteForm, RateLimit, Counter, CourseModule, CourseLesson, CourseQuizQuestion, CourseModuleMaterial, CourseCapstone, TABLES,
  JobOpening, LiveJob, CompanyOpening, EMPLOYMENT_TYPES, Hackathon, SearchEntry, Coupon, findCoupon, SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt, SubscriptionPackage, STANDARD_PACKAGES, PACKAGE_PRICING_VERSION, PACKAGE_FEATURES, LearnerSubscription, LearnerQuizResult, LearnerResume, LearnerJobApplication, LearnerCertificate, PaymentError, LearnerEnrollment, LearnerModuleProgress, BuiltInQuizQuestion, CourseMediaFile, CollegeRegistration,
};

export const ALL_MODELS = [
  Ambassador, User, LoginSession, EmailLink, StaffMember, LearnerProfile, LearnerProgress, LearnerQuestion, Course,
  OnlinePayment, StudentRecord, CourseBatch, WebsiteForm, RateLimit, Counter, CourseModule, CourseLesson, CourseQuizQuestion, CourseModuleMaterial, CourseCapstone,
  JobOpening, LiveJob, CompanyOpening, Hackathon, SearchEntry, Coupon, SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt, SubscriptionPackage, LearnerSubscription, LearnerQuizResult, LearnerResume, LearnerJobApplication, LearnerCertificate, PaymentError, LearnerEnrollment, LearnerModuleProgress, BuiltInQuizQuestion, CourseMediaFile, CollegeRegistration,
];

// next number of a sequence (questionNumber, collegeRegistration, courseBatch)
export async function nextNumber(name) {
  const r = await Counter.findOneAndUpdate({ name }, { $inc: { value: 1 } }, { upsert: true, returnDocument: 'after', lean: true });
  return (r && r.value) || 1;
}
