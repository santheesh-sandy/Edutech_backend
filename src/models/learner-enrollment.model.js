// LearnerEnrollment → collection "learnerEnrollments": one document per learner per enrolled course.
// Its _id is the enrollmentId that learnerModuleProgress, learnerQuizResults and learnerCertificates point to.
// Saved through models/learner-enrollments.js; the website still reads them as learner_state.enrollments.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const learnerEnrollmentSchema = new mongoose.Schema({
  userId: ObjectId,             // → users._id
  courseId: ObjectId,           // → courses._id
  courseNumber: Number,
  courseTitle: String,
  status: String,               // active | completed
  progressPercent: Number,      // 0–100, from the modules
  completedLessons: [String],   // lesson ids finished (m1s1, m1v2 …) and module tests passed (m1q …)
  capstoneCode: String,
  opensEarly: Boolean,          // true: this learner does not wait for the course's start date (npm run open-early)
  // payment, as on the invoice
  invoiceNumber: String,
  transactionId: String,
  orderNumber: String,
  amountPaid: Number,
  listPrice: Number,
  couponCode: String,
  paymentMethod: String,
  packageCode: String,          // opened with a package: amountPaid, listPrice, coupon and invoice are the package's
  packageName: String,
  packageEndsOn: Date,
  creditApplied: Number,
  billingName: String,          // flat (models/flat-fields.js)
  billingPhone: String,
  billingAddress: String,
  billingCity: String,
  billingState: String,
  billingPinCode: String,
  billingCompanyName: String,   // GST invoice
  billingGstNumber: String,
  enrolledOn: String,           // dd/mm/yyyy as shown to the learner
  startedAt: Date,              // when the course was started (enrolment)
  completedAt: Date,            // when every module reached 100 %
  createdAt: Date,
  updatedAt: Date,
}, opts('learnerEnrollments'));
learnerEnrollmentSchema.index({ userId: 1, courseNumber: 1 }, { unique: true });
learnerEnrollmentSchema.index({ courseNumber: 1 });

export const LearnerEnrollment = model('LearnerEnrollment', learnerEnrollmentSchema);
