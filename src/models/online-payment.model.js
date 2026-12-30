// OnlinePayment → collection "ccavenuePayments": CCAvenue payments (cards, UPI, net banking, wallets).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const onlinePaymentSchema = new mongoose.Schema({
  orderNumber: { type: String, unique: true },     // the order id sent to CCAvenue
  purpose: { type: String, enum: ['course', 'registration', 'program', 'package'], default: 'course' },
  userId: ObjectId,
  email: String,
  courseNumber: Number,
  courseTitle: String,
  amount: Number,
  listPrice: Number,
  couponCode: String,
  referralCode: String,           // an ambassador's code typed at checkout; no effect on the price
  referredBy: ObjectId,           // → ambassadors._id: the buyer becomes this ambassador's member when it is paid
  packageCode: String,            // purpose "package": bronze … platinum
  creditApplied: Number,          // purpose "package": ₹ credit of a package bought before, taken off (amount = listPrice − creditApplied)
  creditFrom: ObjectId,           // purpose "package": → the earlier subscription whose credit is used
  packageCourses: [Number],       // purpose "package": the courses the learner chose; they open when it is paid
  paymentMethod: String,          // button clicked in the portal: upi / card / netbanking (CCAvenue opens on it)
  status: { type: String, enum: ['initiated', 'paid', 'failed', 'cancelled'] },
  trackingId: String,             // from CCAvenue
  bankReference: String,
  paymentMode: String,
  gatewayMessage: String,
  billingName: String,            // billing address, and the company + GSTIN of a GST invoice (flat: models/flat-fields.js)
  billingPhone: String,
  billingAddress: String,
  billingCity: String,
  billingState: String,
  billingPinCode: String,
  billingCompanyName: String,
  billingGstNumber: String,
  registrationName: String,       // the form's details (registration / program orders): registrationName, registrationEmail,
  registrationPhone: String,      // registrationCourse, registrationCoupon, registrationSubmission (→ websiteForms) …
  registrationCollege: String,
  invoiceNumber: String,          // a Google program (no enrolment in the portal): its GST invoice; a course's invoice is on its enrolment
  accessOpenedAt: Date,                            // purpose "registration": when the paid course was opened (registration-access.js)
  recheckCount: Number,           // an unfinished order: how often the server has asked CCAvenue about it (payment-recheck.js)
  recheckedAt: Date,
  createdAt: Date,
  completedAt: Date,
}, opts('ccavenuePayments'));
onlinePaymentSchema.index({ userId: 1, createdAt: -1 });
onlinePaymentSchema.index({ email: 1, purpose: 1, status: 1 });

export const OnlinePayment = model('OnlinePayment', onlinePaymentSchema);
