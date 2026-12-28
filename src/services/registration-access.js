// Paid on the Fee Payment form → the course opens by itself; nobody approves anything.
// openPaidRegistration(order) runs when CCAvenue confirms the payment (payment.service.js):
//   portal course    an enrolment, like a course bought in the portal, for the account with the email of the form; when there
//                    is none, for the learner who was signed in while paying; else it waits for that email to sign up
//   Google program   no lessons in the portal: it shows in the learner's "My programs" through their student record, and
//                    its invoice number is kept on the order itself (programInvoice)
// and the student record (studentRecords) gets the course and the payment, so Admin → Learners shows a payer at once.
// openWaitingRegistrations(ctx) runs when a learner opens the dashboard and opens what was paid before they signed up.
// Each order is opened once (ccavenuePayments.accessOpenedAt).
import { Course, User, StaffMember, OnlinePayment, LearnerProgress, StudentRecord, nextStudentCode } from '../models/index.js';
import { PORTAL_COURSE } from '../models/course.model.js';
import { hasEnrollment, addEnrollment } from '../models/learner-enrollments.js';
import { fromFlat } from '../models/flat-fields.js';
import { nextInvoiceNumber } from './invoice-number.js';
import { logPaymentError } from './payment-errors.js';

const lc = (s) => String(s || '').trim().toLowerCase();

// a course or program by the name in the form: a Google program goes by the name on its card
export async function courseByTitle(title) {
  return (await Course.findOne({ courseType: 'google', isDeleted: { $ne: true }, $or: [{ programTitle: title }, { title, programTitle: { $in: [null, ''] } }] }).lean())
    || Course.findOne({ title, isDeleted: { $ne: true }, ...PORTAL_COURSE }).lean();
}

async function ownerOf(order) {
  const byEmail = await User.findOne({ email: lc(order.email) }, { email: 1 }).lean();
  if (byEmail || !order.userId) return byEmail;
  // paid while signed in, with another email on the form (staff who pay for a student do not get the course themselves)
  if (await StaffMember.exists({ userId: order.userId })) return null;
  return User.findById(order.userId, { email: 1 }).lean();
}

async function saveStudent(order, email) {
  const r = fromFlat('registration', order), now = new Date(), title = order.courseTitle;
  const paid = { courseTitle: title, amount: order.amount, orderNumber: order.orderNumber, paidAt: order.completedAt || now };
  const add = () => StudentRecord.updateOne({ email, 'coursePayments.orderNumber': { $ne: order.orderNumber } },
    { $addToSet: { courses: title }, $push: { coursePayments: paid }, $set: { updatedAt: now } });
  if ((await add()).matchedCount || (await StudentRecord.exists({ email }))) return;
  try {
    await StudentRecord.create({ studentCode: await nextStudentCode(), fullName: r.name || '', email, phone: r.phone || '', college: r.college || '', origin: 'Fee payment',
      courses: [title], coursePayments: [paid], status: 'active', createdAt: now, updatedAt: now });
  } catch (e) {
    if (!e || e.code !== 11000) throw e;
    await add(); // two payments of one student at the same moment: the record exists now
  }
}

// a paid Google program has no enrolment to carry its GST invoice number: the order gets it, once
export async function programInvoice(order) {
  if (order.invoiceNumber || !(order.amount > 0)) return;
  await OnlinePayment.updateOne({ _id: order._id, status: 'paid' }, { $set: { invoiceNumber: await nextInvoiceNumber() } });
}

// → 'opened' | 'program' | 'waiting' (no account yet) | 'already' (this order was opened before)
export async function openPaidRegistration(order) {
  const mine = await OnlinePayment.findOneAndUpdate({ _id: order._id, purpose: 'registration', status: 'paid', accessOpenedAt: null }, { $set: { accessOpenedAt: new Date() } }, { returnDocument: 'after', lean: true });
  if (!mine) return 'already';
  const release = () => OnlinePayment.updateOne({ _id: mine._id }, { $set: { accessOpenedAt: null } });
  try {
    const course = mine.courseNumber ? await Course.findOne({ courseNumber: mine.courseNumber }).lean() : await courseByTitle(mine.courseTitle);
    if (!course) throw new Error('the course "' + mine.courseTitle + '" is not in the database any more');
    const owner = await ownerOf(mine);
    await saveStudent(mine, lc(owner ? owner.email : mine.email));
    if (course.courseType === 'google') { await programInvoice(mine); return 'program'; }
    if (!owner) { await release(); return 'waiting'; }
    if (await hasEnrollment(owner._id, course.courseNumber)) {
      await logPaymentError({ stage: 'after-payment', message: 'Paid for a course this learner already has: please refund it', orderNumber: mine.orderNumber, courseNumber: course.courseNumber, userId: owner._id, email: owner.email, amount: mine.amount });
      return 'opened';
    }
    const now = new Date();
    await LearnerProgress.updateOne({ userId: owner._id }, { $set: { updatedAt: now }, $setOnInsert: { lmsData: {} } }, { upsert: true });
    await addEnrollment(owner._id, { courseNumber: course.courseNumber, courseTitle: course.title || mine.courseTitle, transactionId: mine.trackingId || mine.orderNumber, invoiceNumber: await nextInvoiceNumber(),
      orderNumber: mine.orderNumber, enrolledOn: new Date(mine.completedAt || now).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }), completedLessons: [], amountPaid: mine.amount, listPrice: mine.listPrice,
      couponCode: mine.couponCode || '', paymentMethod: 'CCAvenue' + (mine.paymentMode ? ' · ' + mine.paymentMode : ''), billing: billingOf(mine) });
    return 'opened';
  } catch (e) {
    await release();
    throw e;
  }
}
export const billingOf = (o) => { const b = fromFlat('billing', o), r = fromFlat('registration', o); return Object.keys(b).length ? b : { name: r.name || '', phone: r.phone || '' }; };

// paid registrations of this learner whose course is not open yet (paid before the account was made)
export async function openWaitingRegistrations(ctx) {
  if (!ctx.uid || !ctx.email) return 0;
  const list = await OnlinePayment.find({ purpose: 'registration', status: 'paid', accessOpenedAt: null, email: lc(ctx.email) }).sort({ createdAt: 1 }).limit(20).lean();
  let n = 0;
  for (const o of list) {
    try { if ((await openPaidRegistration(o)) !== 'already') n++; } catch (e) {
      // the dashboard still opens; the payment stays waiting and is tried again next time
      await logPaymentError({ stage: 'after-payment', status: 500, message: 'Paid, but the course could not be opened: ' + (e && e.message), orderNumber: o.orderNumber, userId: ctx.uid, email: ctx.email, amount: o.amount });
    }
  }
  return n;
}
