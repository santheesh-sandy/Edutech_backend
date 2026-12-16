// LearnerSubscription → collection "learnerSubscriptions": a package a learner bought (one per purchase).
//   pending    a Scan QR payment waiting for Admin → QR payments
//   active     paid; startsOn … endsOn (1 year). The learner opens up to courseLimit courses (null = all)
//   expired / rejected
// The courses opened with it are enrolments (learnerEnrollments) with paymentMethod "Package · <name>".
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const learnerSubscriptionSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },
  email: String,
  packageCode: String,
  packageName: String,
  price: Number,
  skillCredit: Number,            // ₹ credit from the package, redeemable toward the next stage upgrade
  effectiveValue: Number,         // ₹ price − skill credit
  amountPaid: Number,
  courseLimit: Number,            // null = all courses
  coursesUnlocked: [Number],      // courseNumbers opened with this package
  chosenCourses: [Number],        // chosen before paying (Scan QR); opened when Admin approves the payment
  status: String,                 // pending | active | expired | rejected
  paymentMethod: String,          // UPI (QR) | CCAvenue · <mode>
  paymentReference: String,       // UTR or CCAvenue tracking id
  orderNumber: String,            // CCAvenue order
  qrPaymentId: ObjectId,          // → upiQrPayments._id
  invoiceNumber: String,
  startsOn: Date,
  endsOn: Date,
  createdAt: Date,
  updatedAt: Date,
}, opts('learnerSubscriptions'));
learnerSubscriptionSchema.index({ userId: 1, createdAt: -1 });

export const LearnerSubscription = model('LearnerSubscription', learnerSubscriptionSchema);
