// Enrolments decide who may open a course's videos and documents, so a learner can never add one by themselves.
// When a learner saves their progress (learner_state.enrollments), the server keeps:
//   - every course already on their account, with its payment details unchanged; only progress is taken from the
//     browser: completedLessons and capstoneCode (the chosen capstone project)
//   - a new course only when the server has proof for it:
//       a paid online (CCAvenue) order, a course whose fee in MongoDB is 0 (free: anyone may join), or their student
//       record (Admin → Learners) listing the course
// Anything else the browser sends is dropped. Staff are not limited (Admin tools).
import { Course, OnlinePayment, StudentRecord } from '../models/index.js';
import { enrollmentListOf } from '../models/learner-enrollments.js';
import { PORTAL_COURSE, flagsOff } from '../models/course.model.js';
import { toObjectId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';
import { nextInvoiceNumber } from './invoice-number.js';

const MAX_DONE = 5000;
const short = (v, n) => (typeof v === 'string' && v.length <= n ? v : undefined);
const doneList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length <= 80).slice(0, MAX_DONE) : undefined);
const lc = (s) => String(s || '').trim().toLowerCase();

// the learner-owned part of one enrolment
function progressOf(e) {
  const out = {};
  if (!e || typeof e !== 'object') return out;
  const done = doneList(e.completedLessons); if (done) out.completedLessons = done;
  const capstone = short(e.capstoneCode, 80); if (capstone !== undefined) out.capstoneCode = capstone;
  return out;
}

// payment details the browser may describe for a newly proven enrolment (shown on the invoice)
function detailsOf(e) {
  const out = {};
  if (!e || typeof e !== 'object') return out;
  for (const k of ['transactionId', 'invoiceNumber', 'enrolledOn', 'couponCode', 'paymentMethod']) { const v = short(e[k], 120); if (v !== undefined) out[k] = v; }
  for (const k of ['amountPaid', 'listPrice']) if (Number.isFinite(+e[k]) && +e[k] >= 0 && +e[k] < 1e7) out[k] = +e[k];
  if (e.billing && typeof e.billing === 'object' && !Array.isArray(e.billing) && JSON.stringify(e.billing).length <= 4000) out.billing = e.billing;
  if (e.isRegistration) out.isRegistration = true;
  return out;
}

// course numbers this user may be enrolled in, with the amount the server knows they paid
async function provenCourses(uid, email, wanted) {
  const userId = toObjectId(uid), nums = wanted.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const proof = new Map();
  if (!userId || !nums.length) return proof;
  for (const p of await OnlinePayment.find({ userId, courseNumber: { $in: nums }, purpose: 'course', status: 'paid' }, { courseNumber: 1, amount: 1, paymentMode: 1 }).lean()) proof.set(p.courseNumber, { amountPaid: p.amount, paymentMethod: 'CCAvenue' + (p.paymentMode ? ' · ' + p.paymentMode : '') });
  // a free course (fee 0 in Admin → Courses), open for enrolment
  for (const c of await Course.find({ courseNumber: { $in: nums.filter((n) => !proof.has(n)) }, fee: 0, isDeleted: { $ne: true }, ...flagsOff('isHidden', 'comingSoon'), ...PORTAL_COURSE }, { courseNumber: 1 }).lean()) {
    proof.set(c.courseNumber, { isFree: true, amountPaid: 0, listPrice: 0, paymentMethod: 'Free course', enrolledOn: new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) });
  }
  const left = nums.filter((n) => !proof.has(n));
  if (left.length && email) {
    const student = await StudentRecord.findOne({ email: lc(email), status: { $ne: 'inactive' } }, { courses: 1 }).lean();
    const titles = new Set(((student && student.courses) || []).map(lc).filter(Boolean));
    if (titles.size) {
      for (const c of await Course.find({ courseNumber: { $in: left }, isDeleted: { $ne: true }, ...PORTAL_COURSE }, { courseNumber: 1, title: 1 }).lean()) {
        if (titles.has(lc(c.title))) proof.set(c.courseNumber, { isRegistration: true });
      }
    }
  }
  return proof;
}

// the enrolments the browser sent ([{ courseNumber, completedLessons … }]) → what may be saved for this learner
export async function guardEnrollments(ctx, sent) {
  if (sent != null && !Array.isArray(sent)) throw new ApiError(400, 'enrollments must be a list', '23514');
  const incoming = new Map((sent || []).filter((e) => e && typeof e === 'object' && Number.isInteger(+e.courseNumber)).map((e) => [+e.courseNumber, { ...e, courseNumber: +e.courseNumber }]));
  if (await ctx.isStaff()) return [...incoming.values()];
  const saved = await enrollmentListOf(toObjectId(ctx.uid));
  const out = saved.map((e) => ({ ...e, ...progressOf(incoming.get(e.courseNumber)) }));
  const fresh = [...incoming.keys()].filter((n) => !saved.some((e) => e.courseNumber === n));
  const proof = await provenCourses(ctx.uid, ctx.email, fresh);
  for (const courseNumber of fresh) {
    const p = proof.get(courseNumber), e = incoming.get(courseNumber);
    if (!p) continue; // no payment or registration on the server: not enrolled
    if (p.isFree) { // nothing was paid: no invoice, and no payment details from the browser
      const { isFree, ...free } = p;
      out.push({ courseNumber, completedLessons: [], ...free, ...progressOf(e) });
      continue;
    }
    // a paid course gets its invoice number from the server's series, never the browser's
    const invoice = p.amountPaid != null ? { invoiceNumber: await nextInvoiceNumber() } : {};
    out.push({ courseNumber, completedLessons: [], ...detailsOf(e), ...p, ...invoice, ...progressOf(e) });
  }
  return out;
}
