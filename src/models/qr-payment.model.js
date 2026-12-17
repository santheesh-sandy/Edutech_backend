// QrPayment → collection "upiQrPayments": "Scan QR & pay"; staff check the UPI reference and approve or reject.
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const qrPaymentSchema = new mongoose.Schema({
  userId: ObjectId,
  email: String,
  courseNumber: Number,
  courseTitle: String,
  listPrice: Number,                               // a package: ₹ list price
  creditApplied: Number,                           // a package: ₹ credit of a package bought before, taken off (amount = listPrice − creditApplied)
  packageCode: String,                             // a yearly package (courseNumber is then 9000000 + its order)
  amount: Number,
  upiReference: { type: String, unique: true },   // the 12-digit UTR
  billing: Mixed,
  status: String,                                  // pending | approved | rejected
  submittedAt: Date,
  decidedBy: ObjectId,
  decidedAt: Date,
  decisionNote: String,
}, opts('upiQrPayments'));
qrPaymentSchema.index({ userId: 1, courseNumber: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
qrPaymentSchema.index({ submittedAt: -1 });

export const QrPayment = model('QrPayment', qrPaymentSchema);
