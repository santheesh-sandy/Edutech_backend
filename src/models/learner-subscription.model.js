// LearnerSubscription → collection "learnerSubscriptions": a package a learner bought (one per purchase).
//   pending    a Scan QR payment waiting for Admin → QR payments
//   active     paid; startsOn … endsOn (1 year). The learner opens up to courseLimit courses (null = all)
//   once paid (active), its creditEarned (= skillCredit) comes off the next other package, once (services/package-credit.js)
//   expired / rejected
// The courses opened with it are enrolments (learnerEnrollments) with paymentMethod "Package · <name>".
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const learnerSubscriptionSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },
  email: String,
  packageCode: String,
  packageName: String,
  price: Number,                  // ₹ list price of the package
  creditApplied: Number,          // ₹ taken off this purchase (credit of a package bought before)
  creditFrom: ObjectId,           // → the earlier subscription whose credit was used
  amountPaid: Number,             // ₹ price − creditApplied
  skillCredit: Number,            // ₹ credit this package gives toward the next package
  creditEarned: Number,           // ₹ = skillCredit, set when the payment is confirmed (the year starts)
  creditRedeemedBy: ObjectId,     // → the subscription that used this credit (null = still available)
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
