// Package completion credit (one place for the rule, used by the Packages page, Scan QR and CCAvenue):
//   A package is COMPLETED when all its course places are used (every course it opens; at least one) and each of
//   those courses is completed (learnerEnrollments.status "completed"). completedAt is then set on the subscription.
//   Its credit (subscriptionPackages.skillCredit: Bronze ₹500, Silver ₹1,000, Gold ₹1,500, Platinum ₹2,000) is
//   EARNED then, never before, and comes off the next OTHER package the learner buys (not a renewal of the same one),
//   once: the subscription that used it is kept in creditRedeemedBy. A Scan QR payment holds the credit while it waits; a rejected payment gives it back.
//   When a learner has more than one unused credit, the largest is used first.
import { LearnerSubscription, LearnerEnrollment } from '../models/index.js';

const MIN_AMOUNT = 1; // a package never costs less than ₹1

// mark the learner's packages that are now completed
export async function refreshCompleted(userId) {
  const open = await LearnerSubscription.find({ userId, status: { $in: ['active', 'expired'] }, completedAt: null, 'coursesUnlocked.0': { $exists: true } }).lean();
  for (const s of open) {
    const n = s.coursesUnlocked.length;
    if (s.courseLimit != null && n < s.courseLimit) continue; // places still unused
    const done = await LearnerEnrollment.countDocuments({ userId, courseNumber: { $in: s.coursesUnlocked }, status: 'completed' });
    if (done >= n) await LearnerSubscription.updateOne({ _id: s._id, completedAt: null }, { $set: { completedAt: new Date(), creditEarned: s.skillCredit || 0, updatedAt: new Date() } });
  }
}

// the credits the learner can use now, largest first: [{ amount, from (subscription id), fromName, fromCode }]
export async function availableCredits(userId) {
  const list = await LearnerSubscription.find({ userId, completedAt: { $ne: null }, creditEarned: { $gt: 0 }, creditRedeemedBy: null }).sort({ creditEarned: -1, completedAt: 1 }).lean();
  return list.map((s) => ({ amount: s.creditEarned, from: s._id, fromName: s.packageName, fromCode: s.packageCode }));
}
const NONE = { amount: 0, from: null, fromName: null, fromCode: null };
// the credit that comes off package p: the largest one earned by completing ANOTHER package
export const creditFor = (p, credits) => credits.find((c) => c.fromCode !== p.packageCode) || NONE;

// what the learner pays for package p with that credit
export function quote(p, credit = { amount: 0 }) {
  const amount = Math.max(MIN_AMOUNT, (p.price || 0) - (credit.amount || 0));
  const applied = (p.price || 0) - amount;
  return { price: p.price, creditApplied: applied, creditFrom: applied ? credit.from : null, creditFromName: applied ? credit.fromName : null, amount };
}

// take the credit for the subscription forSubId (false when another purchase took it first)
export async function holdCredit(fromId, forSubId) {
  if (!fromId) return true;
  const r = await LearnerSubscription.updateOne({ _id: fromId, creditRedeemedBy: null }, { $set: { creditRedeemedBy: forSubId, updatedAt: new Date() } });
  return r.modifiedCount === 1;
}
// a payment that was rejected gives its credit back
export async function releaseCredit(forSubId) {
  await LearnerSubscription.updateMany({ creditRedeemedBy: forSubId }, { $set: { creditRedeemedBy: null, updatedAt: new Date() } });
}
