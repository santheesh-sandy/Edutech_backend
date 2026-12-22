// What a course opened with a package shows as its payment: the package's own invoice (one invoice for all its courses).
// Used when the course is opened, and by `npm run tidy:db` for enrolments saved before with amountPaid 0.
import { LearnerProfile, OnlinePayment } from '../models/index.js';
import { fromFlat } from '../models/flat-fields.js';

export async function packageInvoice(sub) {
  const order = sub.orderNumber ? await OnlinePayment.collection.findOne({ orderNumber: sub.orderNumber }) : null;
  let billing = fromFlat('billing', order);
  if (!billing.name) {
    const p = await LearnerProfile.collection.findOne({ userId: sub.userId }, { projection: { fullName: 1, phone: 1, address: 1, city: 1, state: 1, pinCode: 1 } });
    if (p) billing = { ...Object.fromEntries([['name', p.fullName], ['phone', p.phone], ['address', p.address], ['city', p.city], ['state', p.state], ['pinCode', p.pinCode]].filter(([, v]) => v)), ...billing };
  }
  return { packageName: sub.packageName || '', amountPaid: sub.amountPaid ?? sub.price ?? 0, listPrice: sub.price ?? 0, creditApplied: sub.creditApplied || 0, couponCode: sub.couponCode || '', billing };
}

// the address given with a payment also fills the learner's profile (only boxes that are still empty)
export async function profileGaps(order) {
  if (!order || !order.userId) return null;
  const b = fromFlat('billing', order), p = (await LearnerProfile.collection.findOne({ userId: order.userId })) || {};
  const set = {};
  for (const [to, from] of [['fullName', 'name'], ['phone', 'phone'], ['address', 'address'], ['city', 'city'], ['state', 'state'], ['pinCode', 'pinCode']]) {
    if (b[from] && !p[to]) set[to] = String(b[from]).slice(0, 200);
  }
  return Object.keys(set).length ? set : null;
}
export async function fillProfile(order) {
  const set = await profileGaps(order);
  if (set) await LearnerProfile.collection.updateOne({ userId: order.userId }, { $set: { ...set, updatedAt: new Date() }, $setOnInsert: { email: order.email } }, { upsert: true });
  return !!set;
}
