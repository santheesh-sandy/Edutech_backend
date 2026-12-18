// Coupon → collection "discountCoupons": codes typed on the website's course price card (a fixed amount off, in rupees).
// The learning portal's checkout takes these too (as well as the % codes in PAYMENT_COUPONS in .env).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const couponSchema = new mongoose.Schema({
  couponCode: { type: String, required: true, uppercase: true, trim: true },
  discountAmount: { type: Number, required: true, min: 0 },
  message: String,
  // only for these courses (courseNumber), e.g. [26] for a MIRP code; empty or missing = every course
  courseNumbers: { type: [Number], default: undefined },
  isActive: { type: Boolean, default: true },
  createdAt: Date,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('discountCoupons'));
couponSchema.index({ couponCode: 1 }, { unique: true });

export const Coupon = model('Coupon', couponSchema);

// an active coupon by its code, whatever its capitals ("Ingage" = "INGAGE"), or null.
// With a course: a code limited to other courses gives { notForCourse: true } (the caller says why).
export async function findCoupon(code, courseNumber) {
  const k = String(code || '').trim().slice(0, 40);
  if (!k) return null;
  const re = new RegExp('^' + k.replace(/[.*+?^${}()|[\]\\]/g, (ch) => '\\' + ch) + '$', 'i');
  const c = await Coupon.findOne({ couponCode: re, isActive: { $ne: false } }, { _id: 0, couponCode: 1, discountAmount: 1, message: 1, courseNumbers: 1 }).lean();
  if (!c) return null;
  const only = (c.courseNumbers || []).map(Number).filter((n) => n > 0);
  if (only.length && !only.includes(Number(courseNumber))) return { notForCourse: true }; // no course given: not for it either
  return c;
}
