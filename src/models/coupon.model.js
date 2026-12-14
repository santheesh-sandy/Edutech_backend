// Coupon → collection "discountCoupons": codes typed on the website's course price card (a fixed amount off, in rupees).
// The learning portal's checkout codes are separate: PAYMENT_COUPONS in .env.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const couponSchema = new mongoose.Schema({
  couponCode: { type: String, required: true, uppercase: true, trim: true },
  discountAmount: { type: Number, required: true, min: 0 },
  message: String,
  isActive: { type: Boolean, default: true },
  createdAt: Date,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('discountCoupons'));
couponSchema.index({ couponCode: 1 }, { unique: true });

export const Coupon = model('Coupon', couponSchema);
