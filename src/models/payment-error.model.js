// PaymentError → collection "paymentErrors": server only; every payment problem, for the team to look into.
//   source  server (CCAvenue answer, order checks) or browser (checkout, a portal page that failed to draw)
//   stage   where it happened: order, response, pay-page, checkout, qr-submit, page:learn …
//   orderNumber / courseNumber / userId / email / amount: whatever is known; gateway: what CCAvenue said
// Kept for a year (expiresAt), then MongoDB removes them.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const paymentErrorSchema = new mongoose.Schema({
  source: String,
  stage: String,
  message: String,
  status: Number,
  orderNumber: String,
  courseNumber: Number,
  userId: ObjectId,
  email: String,
  amount: Number,
  // gatewayOrderStatus, gatewayStatusMessage … and detailCode, detailPurpose … (flat: models/flat-fields.js)
  page: String,
  userAgent: String,
  createdAt: Date,
  expiresAt: Date,
}, opts('paymentErrors'));
paymentErrorSchema.index({ createdAt: -1 });
paymentErrorSchema.index({ orderNumber: 1 });
paymentErrorSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PaymentError = model('PaymentError', paymentErrorSchema);
