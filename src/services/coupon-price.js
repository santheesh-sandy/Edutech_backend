// What a learner pays with a discount code. Used by every payment the Fee Payment form makes (a course online, a package
// online or by Scan QR) and by the portal's course checkout, so the price is always worked out the same way:
//   an Admin coupon (₹ off or a fixed price, collection discountCoupons) or a % code of PAYMENT_COUPONS (.env).
// courseNumber: the course the code is for; packageCode: the package (a code limited to others is refused).
// The result never goes below minFee (or the amount itself when that is lower), nor above the amount.
import { findCoupon } from '../models/index.js';
import { couponKey } from '../models/coupon.model.js';
import { ApiError } from '../utils/api-error.js';

export async function withCoupon(raw, amount, { courseNumber, packageCode, percentCodes = {}, minFee = 1 } = {}) {
  const code = couponKey(raw);
  if (!code) return { amount, couponCode: null, discount: 0 };
  let less;
  if (percentCodes[code]) less = Math.floor((amount * (100 - percentCodes[code])) / 100);
  else {
    const c = await findCoupon(code, courseNumber, packageCode);
    if (!c) throw new ApiError(400, 'Invalid coupon code.', 'invalid_coupon');
    if (c.notForCourse) throw new ApiError(400, packageCode ? 'This coupon code is not valid for this package.' : courseNumber ? 'This coupon code is not valid for this course.' : 'This coupon code is not valid for packages.', 'coupon_not_for_course');
    less = +c.fixedPrice > 0 ? Math.min(amount, Math.round(+c.fixedPrice)) : amount - Math.round(Number(c.discountAmount) || 0);
  }
  const pay = Math.max(Math.min(minFee, amount), less);
  return { amount: pay, couponCode: code, discount: amount - pay };
}
