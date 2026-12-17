// Package credit (one place for the rule, used by the Packages page, Scan QR and CCAvenue):
//   A package's credit (subscriptionPackages.skillCredit: Bronze ₹500, Silver ₹1,000, Gold ₹1,500, Platinum ₹2,000) is
//   EARNED when the package is bought: once its payment is confirmed (status active, later expired). It comes off an
//   UPGRADE only, in the order the packages are shown (Bronze → Silver → Gold → Platinum), never a lower package or a
//   renewal; Platinum, the top one, has nothing above it, so its credit comes off Platinum bought again. Used once: the
//   subscription that used it is kept in creditRedeemedBy. A Scan QR payment holds the credit while it waits; a rejected payment gives it back.
//   When a learner has more than one unused credit, the largest is used first.
import { LearnerSubscription } from '../models/index.js';

const MIN_AMOUNT = 1; // a package never costs less than ₹1
const PAID = ['active', 'expired'];

// the credits the learner can use now, largest first: [{ amount, from (subscription id), fromName, fromCode }]
export async function availableCredits(userId) {
  const list = await LearnerSubscription.find({ userId, status: { $in: PAID }, skillCredit: { $gt: 0 }, creditRedeemedBy: null }).sort({ skillCredit: -1, createdAt: 1 }).lean();
  return list.map((s) => ({ amount: s.creditEarned ?? s.skillCredit, from: s._id, fromName: s.packageName, fromCode: s.packageCode }));
}
const NONE = { amount: 0, from: null, fromName: null, fromCode: null };
// the credit that comes off package p (of the packages on sale, in their order): the largest one earned by buying a
// lower package, or, for the top package, the top package itself
export function creditFor(p, credits, packs) {
  const rank = new Map(packs.map((x) => [x.packageCode, x.sortOrder || 0]));
  const top = Math.max(...packs.map((x) => x.sortOrder || 0));
  const mine = rank.get(p.packageCode);
  return credits.find((c) => rank.has(c.fromCode) && (rank.get(c.fromCode) < mine || (c.fromCode === p.packageCode && mine === top))) || NONE;
}
// a subscription's own credit is ready for the next package
export const creditReady = (s) => PAID.includes(s.status) && (s.creditEarned ?? s.skillCredit) > 0 && !s.creditRedeemedBy;

// what the learner pays for package p with that credit
export function quote(p, credit = NONE) {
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
