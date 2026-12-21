// Coupon → collection "discountCoupons": codes typed on the website's course price card: a fixed amount off (discountAmount,
// in rupees) or a fixed price (fixedPrice: the learner pays that, e.g. ₹2,500 for MIRP with MIRPDECEMBERLAUNCH).
// The learning portal's checkout takes these too (as well as the % codes in PAYMENT_COUPONS in .env).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const couponSchema = new mongoose.Schema({
  couponCode: { type: String, required: true, uppercase: true, trim: true },
  discountAmount: { type: Number, default: 0, min: 0 },
  fixedPrice: { type: Number, min: 1 },   // when set: the price with this code (never more than the price without it)
  message: String,
  // only for these courses (courseNumber), e.g. [26] for a MIRP code; empty or missing = every course
  courseNumbers: { type: [Number], default: undefined },
  // only for these yearly packages (packageCode), e.g. ['silver']. A code with courseNumbers or packageCodes is limited to
  // those; one with neither works for every course and package
  packageCodes: { type: [String], default: undefined },
  isActive: { type: Boolean, default: true },
  createdAt: Date,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('discountCoupons'));
couponSchema.index({ couponCode: 1 }, { unique: true });

export const Coupon = model('Coupon', couponSchema);

// the code as typed, without spaces ("MIRP December Launch" = "MIRPDECEMBERLAUNCH")
export const couponKey = (code) => String(code || '').replace(/\s+/g, '').toUpperCase().slice(0, 40);
// an active coupon by its code, whatever its capitals ("Ingage" = "INGAGE") or spaces, or null.
// For a course (courseNumber) or a package (packageCode): a code limited to others gives { notForCourse: true } (the caller says why).
export async function findCoupon(code, courseNumber, packageCode) {
  const k = couponKey(code);
  if (!k) return null;
  const re = new RegExp('^' + k.replace(/[.*+?^${}()|[\]\\]/g, (ch) => '\\' + ch) + '$', 'i');
  const c = await Coupon.findOne({ couponCode: re, isActive: { $ne: false } }, { _id: 0, couponCode: 1, discountAmount: 1, fixedPrice: 1, message: 1, courseNumbers: 1, packageCodes: 1 }).lean();
  if (!c) return null;
  const courses = (c.courseNumbers || []).map(Number).filter((n) => n > 0), pkgs = (c.packageCodes || []).map((p) => String(p).toLowerCase());
  if (courses.length || pkgs.length) {
    const ok = packageCode ? pkgs.includes(String(packageCode).toLowerCase()) : courses.includes(Number(courseNumber)); // neither given: not for it either
    if (!ok) return { notForCourse: true };
  }
  return c;
}
