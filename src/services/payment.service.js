// CCAvenue online payments (cards, UPI, net banking, wallets). Two kinds of order:
//   course        a signed-in learner buys a course in the portal; on success the course is added to their enrolments
//   registration  the Registration & payment form (no sign-in): on success the course opens by itself (registration-access.js)
// 1. createOrder: the fee is read from MongoDB (the course, or the program's price), never from the browser; the order is
//    saved as "initiated" and the request is encrypted with the CCAvenue working key. The browser then posts
//    them to CCAvenue's payment page (as encRequest and access_code, the names CCAvenue asks for).
// 2. handleResponse: CCAvenue posts the encrypted result back (redirect_url / cancel_url). It is decrypted and checked
//    against the saved order (order id, amount, currency). Each order is settled once.
// 3. An order whose answer never came back is looked up at CCAvenue by the server (payment-recheck.js).
import { PORTAL_COURSE } from '../models/course.model.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Course, OnlinePayment, LearnerProgress, WebsiteForm, RateLimit } from '../models/index.js';
import { withCoupon } from './coupon-price.js';
import { referralFor, linkBuyer } from './ambassador.service.js';
import { nextInvoiceNumber } from './invoice-number.js';
import { logPaymentError } from './payment-errors.js';
import { toFlat, fromFlat } from '../models/flat-fields.js';
import { fillProfile } from './package-invoice.js';
import { courseByTitle, openPaidRegistration, programInvoice } from './registration-access.js';
import { hasEnrollment, addEnrollment } from '../models/learner-enrollments.js';
import { toObjectId, isObjectIdText } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';
import { createBankList, pickOption } from './ccavenue-banks.js';

// CCAvenue's encryption, the same as its Node.js integration kit. The kit has two versions and an account uses one of them
// (CCAVENUE_ENCRYPTION): each has its own address at CCAvenue.
//   aes-256   AES-256-GCM, key = the 32-character working key, hex text of: random IV (12 bytes) + data + check tag (16 bytes)
//   aes-128   AES-128-CBC, key = MD5(working key), fixed IV 0x00…0x0f, hex text
const IV = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
const keyOf = (workingKey) => createHash('md5').update(workingKey).digest();
const CIPHERS = {
  'aes-128': {
    path: '/transaction/transaction.do',
    encrypt(text, workingKey) {
      const c = createCipheriv('aes-128-cbc', keyOf(workingKey), IV);
      return Buffer.concat([c.update(text, 'utf8'), c.final()]);
    },
    decrypt(data, workingKey) {
      const d = createDecipheriv('aes-128-cbc', keyOf(workingKey), IV);
      return Buffer.concat([d.update(data), d.final()]);
    },
  },
  'aes-256': {
    path: '/gTransaction.do',
    encrypt(text, workingKey) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', Buffer.from(workingKey, 'utf8'), iv);
      return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]);
    },
    decrypt(data, workingKey) { // throws when the answer was changed on the way
      const d = createDecipheriv('aes-256-gcm', Buffer.from(workingKey, 'utf8'), data.subarray(0, 12), { authTagLength: 16 });
      d.setAuthTag(data.subarray(-16));
      return Buffer.concat([d.update(data.subarray(12, -16)), d.final()]);
    },
  },
};
export const encrypt = (text, workingKey, version = 'aes-128') => CIPHERS[version].encrypt(text, workingKey).toString('hex');
export const decrypt = (hex, workingKey, version = 'aes-128') => CIPHERS[version].decrypt(Buffer.from(String(hex), 'hex'), workingKey).toString('utf8');
export const gatewayUrl = ({ live, encryption }) => `https://${live ? 'secure' : 'test'}.ccavenue.com${CIPHERS[encryption].path}?command=initiateTransaction`;

// what CCAvenue said, kept with any error (never card details)
const gatewayOf = (f) => ({ orderStatus: f.order_status, statusCode: f.status_code, statusMessage: f.status_message, failureMessage: f.failure_message, amount: f.amount, currency: f.currency, paymentMode: f.payment_mode, cardName: f.card_name, trackingId: f.tracking_id, bankReference: f.bank_ref_no });

const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
// billing fields with only the characters CCAvenue's billing page takes (integration kit: name/city/state letters and
// spaces; address letters, numbers, # , ( ) / . - and spaces); anything else is dropped so CCAvenue does not refuse the order
const only = (v, re, n) => clip(String(v == null ? '' : v).replace(re, ' ').replace(/\s+/g, ' '), n);
const NAME = /[^A-Za-z ]/g, ADDR = /[^A-Za-z0-9#,()/.\- ]/g;
const okMail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 320;

// the billing address as typed at checkout: only the boxes of the form, at most their length
const BILLING = { name: 120, phone: 20, address: 150, city: 80, state: 60, pinCode: 10, companyName: 200, gstNumber: 15 };
function cleanBilling(b) {
  const out = {};
  if (b && typeof b === 'object') for (const [k, n] of Object.entries(BILLING)) { const v = clip(b[k], n); if (v) out[k] = v; }
  return out;
}

// fee of a program or course chosen by name in the registration form: null = not sold online
async function feeByTitle(title) {
  const c = await courseByTitle(title);
  const fee = c && +c.fee > 0 && !c.comingSoon && !c.isHidden ? Math.round(+c.fee) : null;
  return { fee, course: c };
}

// the button the learner clicked, so CCAvenue's page opens straight on it (unknown or none: CCAvenue's full page)
//   UPI → OPTUPI · Debit card → OPTDBCRD · Credit card (or just "card") → OPTCRDC · Net banking → OPTNBK
export const PAY_OPTIONS = { upi: 'OPTUPI', card: 'OPTCRDC', credit: 'OPTCRDC', 'credit card': 'OPTCRDC', debit: 'OPTDBCRD', 'debit card': 'OPTDBCRD',
  netbanking: 'OPTNBK', 'net banking': 'OPTNBK', nb: 'OPTNBK' };
const payOption = (m) => PAY_OPTIONS[String(m || '').trim().toLowerCase()];

export function createPaymentService({ config, skillPlans }) {
  const cc = config.ccavenue;
  const banks = createBankList({ config }); // net banking: banks taking payments now and banks that are down
  const ready = () => !!(cc.merchantId && cc.accessCode && cc.workingKey);
  // Only server-configured origins can receive an encrypted payment response.
  const paymentBase = () => cc.publicUrl || config.publicUrl;
  const returnUrl = () => paymentBase() + '/api/payments/ccavenue/response';

  const newId = () => 'ING' + Date.now().toString(36).toUpperCase() + randomBytes(3).toString('hex').toUpperCase();
  // the tab the learner picked, only if CCAvenue has it switched on for this merchant (live: its list of payment types,
  // kept 5 minutes); otherwise none, so CCAvenue opens on the options it has instead of an error
  async function usableOption(opt) {
    if (!opt || !cc.live) return opt;
    const known = await Promise.race([banks().catch(() => null), new Promise((ok) => setTimeout(() => ok(null), 2500))]);
    const use = pickOption(opt, known && known.options);
    // cards picked but CCAvenue has no card option for this merchant: say so, instead of a page without cards
    // Cards picked, but CCAvenue has not activated Credit Card / Debit Card on this merchant account: its payment options
    // (getJsonData) list no OPTCRDC / OPTDBCRD, and an order asking for them fails on CCAvenue with error 10003. Only
    // CCAvenue can switch cards on; then this passes by itself. Admin → payment errors gets the exact reason.
    if (!use && /^OPT(CRDC|DBCRD)$/.test(opt)) {
      const why = 'CCAvenue has not activated ' + (opt === 'OPTCRDC' ? 'Credit Card' : 'Debit Card') + ' on our merchant account: its active payment options are ' +
        (known.options.join(', ') || 'none') + ' (no OPTCRDC / OPTDBCRD), and a card order fails there with error 10003. Ask CCAvenue support to activate Credit Card and Debit Card.';
      await logPaymentError({ stage: 'checkout', status: 409, message: why, details: { code: 'card_off', paymentOption: opt, activeOptions: known.options } }).catch(() => {});
      throw new ApiError(409, 'Card payment is not available yet: CCAvenue has not activated cards on our account. Please pay by UPI or net banking, or WhatsApp 99416 56492.', 'card_off');
    }
    return use;
  }
  async function request(o, billing, params) {
    if (params && params.payment_option) params = { ...params, payment_option: await usableOption(params.payment_option) };
    const p = {
      merchant_id: cc.merchantId, order_id: o.orderNumber, currency: 'INR', amount: o.amount.toFixed(2),
      redirect_url: returnUrl(), cancel_url: returnUrl(), language: 'EN',
      billing_name: only(billing.name, NAME, 60), billing_email: clip(billing.email, 70), billing_tel: String(billing.phone || '').replace(/\D/g, '').slice(-10),
      billing_address: only(billing.address, ADDR, 150), billing_city: only(billing.city, NAME, 30), billing_state: only(billing.state, NAME, 30),
      billing_zip: String(billing.pinCode || '').replace(/\D/g, '').slice(0, 6), billing_country: 'India',
      ...params,
    };
    for (const k of Object.keys(p)) if (p[k] == null) delete p[k]; // optional fields left out
    const plain = Object.entries(p).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    return { orderId: o.orderNumber, amount: o.amount, popup: p.integration_type === 'iframe_normal', gatewayUrl: gatewayUrl(cc), encryptedRequest: encrypt(plain, cc.workingKey, cc.encryption), accessCode: cc.accessCode };
  }

  // an ambassador's code typed at checkout → what the order keeps ({} without one)
  async function referralOf(ctx, code, email) {
    if (!String(code || '').trim()) return {};
    const a = await referralFor(code, { uid: ctx.uid, email });
    return { referralCode: a.referralCode, referredBy: a._id };
  }

  // Registration & payment form: { registration: { name, email, phone, college?, course (title) }, billing: { address, city, state, pinCode, companyName?, gstNumber? } }
  async function createRegistrationOrder(ctx, r, bill) {
    const reg = { name: clip(r.name, 120), email: clip(r.email, 320).toLowerCase(), phone: clip(r.phone, 20), college: clip(r.college, 200), course: clip(r.course, 200) };
    if (!reg.name || !okMail(reg.email) || !/^[+\d][\d\s-]{7,}$/.test(reg.phone) || !reg.course) throw new ApiError(400, 'Please fill in the name, email, phone and course.');
    const billing = { ...cleanBilling(bill), name: reg.name, phone: reg.phone };
    const { fee, course } = await feeByTitle(reg.course), portal = !!course && course.courseType !== 'google';
    if (!fee) throw new ApiError(400, 'This course cannot be paid online. Please WhatsApp 99416 56492 and we will help you.');
    // a signed-in learner who has the course already must not pay for it again
    if (portal && ctx.uid && reg.email === String(ctx.email || '').toLowerCase() && (await hasEnrollment(toObjectId(ctx.uid), course.courseNumber))) throw new ApiError(409, 'You already have this course. Open it in My Learning.', 'already_enrolled');
    // a coupon typed on the Fee Payment form
    const cp = await withCoupon(r.coupon, fee, { courseNumber: portal ? course.courseNumber : -1, percentCodes: config.coupons, minFee: config.minFee });
    if (cp.couponCode) Object.assign(reg, { coupon: cp.couponCode, discount: cp.discount, listPrice: fee });
    const o = { orderNumber: newId(), purpose: 'registration', userId: toObjectId(ctx.uid), email: reg.email, courseNumber: course.courseNumber, courseTitle: reg.course, amount: cp.amount, listPrice: fee, couponCode: cp.couponCode, ...(await referralOf(ctx, r.referralCode, reg.email)), ...toFlat('registration', reg), ...toFlat('billing', billing), status: 'initiated', createdAt: new Date() };
    await OnlinePayment.create(o);
    return request(o, { ...billing, email: reg.email }, { merchant_param1: 'registration', merchant_param3: reg.college.slice(0, 100), payment_option: payOption(r.paymentMethod) });
  }

  // website program registration: charged the program's own fee (Admin → Courses, as on its course page); PROGRAM_FEE only
  // for a program the database does not have. The order is made with the form; the learner opens payUrl,
  // a page on this server that sends them on to CCAvenue (a form post the website's own page could not make)
  async function createProgramOrder(r) {
    const reg = { name: clip(r.name, 120), email: clip(r.email, 320).toLowerCase(), phone: clip(r.phone, 20), college: clip(r.college, 200), course: clip(r.program, 200), submission: r.submission };
    const { fee, course } = await feeByTitle(reg.course);
    if (course && course.fee === 0) return null; // a free program: registered, nothing to pay
    const o = { orderNumber: newId(), purpose: 'program', userId: null, email: reg.email, courseNumber: null, courseTitle: reg.course, amount: fee || config.programFee, ...toFlat('registration', reg), status: 'initiated', createdAt: new Date() };
    await OnlinePayment.create(o);
    return { orderId: o.orderNumber, amount: o.amount, payUrl: paymentBase() + '/api/payments/ccavenue/pay/' + o.orderNumber };
  }

  // HTML page that posts the order to CCAvenue (orders still unpaid and under 2 hours old)
  async function payPage(orderId) {
    if (!ready()) throw new ApiError(503, 'Online payment is not set up yet.', 'payments_off');
    const o = await OnlinePayment.findOne({ orderNumber: String(orderId) }).lean();
    if (!o || o.purpose !== 'program') { await logPaymentError({ stage: 'pay-page', status: 404, message: 'Payment link for an unknown order', orderNumber: orderId }); throw new ApiError(404, 'Order not found', 'not_found'); }
    if (o.status !== 'initiated' || Date.now() - new Date(o.createdAt) > 2 * 3600e3) await logPaymentError({ stage: 'pay-page', status: 410, message: 'Payment link opened after it expired (order ' + o.status + ')', orderNumber: o.orderNumber, email: o.email, amount: o.amount });
    if (o.status !== 'initiated' || Date.now() - new Date(o.createdAt) > 2 * 3600e3) throw new ApiError(410, 'This payment link has expired. Please register again.', 'expired');
    const reg = fromFlat('registration', o);
    const r = await request(o, reg, { merchant_param1: 'program', merchant_param3: String(reg.college || '').slice(0, 100) });
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Secure payment</title></head>'
      + '<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px"><p>Taking you to CCAvenue secure payment for ₹' + esc(o.amount) + '…</p>'
      + '<form id="f" method="post" action="' + esc(r.gatewayUrl) + '"><input type="hidden" name="encRequest" value="' + esc(r.encryptedRequest) + '"><input type="hidden" name="access_code" value="' + esc(r.accessCode) + '">'
      + '<noscript><button type="submit">Continue to payment</button></noscript></form><script>document.getElementById("f").submit()</script></body></html>';
  }

  // an order that could not be made is logged when it is a server problem (not a learner's own mistake such as a wrong coupon)
  async function createOrder(ctx, body = {}) {
    try { return await makeOrder(ctx, body); } catch (e) {
      const st = e && e.status;
      if (!st || st >= 500) await logPaymentError({ stage: 'order', status: st || 500, message: (e && e.message) || String(e), userId: ctx.uid, email: ctx.email, courseNumber: body.courseNumber, details: body.registration ? { registrationCourse: String(body.registration.course || '').slice(0, 200) } : undefined });
      throw e;
    }
  }
  async function makeOrder(ctx, body = {}) {
    if (!ready()) throw new ApiError(503, 'Online payment is not set up yet. Please WhatsApp 99416 56492 and we will help you.', 'payments_off');
    if (body.registration && typeof body.registration === 'object') return createRegistrationOrder(ctx, { ...body.registration, referralCode: body.referralCode, paymentMethod: body.registration.paymentMethod || body.paymentMethod }, body.billing);
    if (body.packageCode) return createPackageOrder(ctx, body);
    const { courseNumber } = body, billing = cleanBilling(body.billing);
    if (!ctx.uid) throw new ApiError(401, 'Please log in to pay', 'no_session');
    const id = Number(courseNumber);
    const row = Number.isInteger(id) && id > 0 ? await Course.findOne({ courseNumber: id, isDeleted: { $ne: true }, ...PORTAL_COURSE }).lean() : null;
    const d = row || {};
    const list = Math.round(Number(d.fee));
    if (!list || list <= 0 || d.comingSoon || d.isHidden) throw new ApiError(400, 'This course cannot be bought online yet.');
    // a discount code, as in the portal's checkout: a % code of PAYMENT_COUPONS, or an Admin coupon (₹ off);
    // fee = list price less the discount, never below the minimum fee
    const cp = await withCoupon(body.couponCode, list, { courseNumber: id, percentCodes: config.coupons, minFee: config.minFee });
    const fee = cp.amount, code = cp.couponCode;
    const already = await hasEnrollment(toObjectId(ctx.uid), id);
    if (already) throw new ApiError(409, 'You are already enrolled in this course.', 'already_enrolled');
    const o = { orderNumber: newId(), purpose: 'course', userId: toObjectId(ctx.uid), email: ctx.email, courseNumber: id, courseTitle: d.title || '', amount: fee, listPrice: list, couponCode: code || null, ...(await referralOf(ctx, body.referralCode, ctx.email)), paymentMethod: payOption(body.paymentMethod) ? String(body.paymentMethod).toLowerCase() : null, ...toFlat('billing', billing), status: 'initiated', createdAt: new Date() };
    await OnlinePayment.create(o);
    return request(o, { ...billing, email: ctx.email }, { merchant_param1: String(id), merchant_param2: ctx.uid, payment_option: payOption(body.paymentMethod),
      // the portal shows CCAvenue in a popup on the same page (CCAvenue iframe checkout)
      integration_type: body.frame && cc.popup ? 'iframe_normal' : undefined });
  }

  // a yearly package (Dashboard → Packages): paid once, the year starts in handleResponse
  async function createPackageOrder(ctx, body) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in to pay', 'no_session');
    if (!skillPlans) throw new ApiError(503, 'Packages are not available.', 'packages_off');
    const p = (await skillPlans.packages()).find((x) => x.packageCode === String(body.packageCode).toLowerCase());
    if (!p) throw new ApiError(400, 'Choose a package.', 'bad_request');
    const courses = await skillPlans.pickCourses(toObjectId(ctx.uid), body.courses, p);
    const q = await skillPlans.quoteFor(toObjectId(ctx.uid), p); // full price − the credit of a package bought before
    // then a coupon typed on the Fee Payment form (only codes for every course work on a package)
    const cp = await withCoupon(body.couponCode, q.amount, { packageCode: p.packageCode, percentCodes: config.coupons, minFee: config.minFee });
    const billing = cleanBilling(body.billing);
    const o = { orderNumber: newId(), purpose: 'package', packageCode: p.packageCode, creditApplied: q.creditApplied, creditFrom: q.creditFrom, packageCourses: courses, userId: toObjectId(ctx.uid), email: ctx.email, courseNumber: null, courseTitle: p.name + ' package',
      amount: cp.amount, listPrice: p.price, couponCode: cp.couponCode, couponDiscount: cp.discount || undefined, ...(await referralOf(ctx, body.referralCode, ctx.email)), paymentMethod: payOption(body.paymentMethod) ? String(body.paymentMethod).toLowerCase() : null, ...toFlat('billing', billing), status: 'initiated', createdAt: new Date() };
    await OnlinePayment.create(o);
    return request(o, { ...billing, email: ctx.email }, { merchant_param1: 'package', merchant_param2: ctx.uid, payment_option: payOption(body.paymentMethod),
      integration_type: body.frame && cc.popup ? 'iframe_normal' : undefined });
  }

  // returns the site address to send the learner to
  async function handleResponse({ encResp }) {
    const site = config.siteUrl;
    let f;
    try { f = Object.fromEntries(new URLSearchParams(decrypt(encResp || '', cc.workingKey, cc.encryption))); } catch (e) {
      await logPaymentError({ stage: 'response', message: 'CCAvenue answer could not be read (wrong working key or changed data): ' + (e && e.message), details: { length: String(encResp || '').length } });
      return site + '/payment-failed?status=failed';
    }
    const o = await OnlinePayment.findOne({ orderNumber: String(f.order_id || '') }).lean();
    if (!o) { const gateway = gatewayOf(f); await logPaymentError({ stage: 'response', message: 'CCAvenue answered for an order that is not in MongoDB', orderNumber: f.order_id, gateway }); return site + '/payment-failed?status=failed'; }
    const { ok, st } = await settle(o, f);
    const paid = ok || o.status === 'paid';
    return site + (paid ? '/payment-success' : '/payment-failed') + '?order_id=' + encodeURIComponent(o.orderNumber) + (o.courseNumber ? '&course=' + o.courseNumber : '') + '&kind=' + (o.purpose || 'course') + (paid ? '' : '&status=' + st);
  }

  // CCAvenue's fields for a saved order → the payment is recorded once, and what was bought opens
  // givenAlready: the learner has it by another payment since, so nothing is opened a second time
  async function settle(o, f, { givenAlready = false } = {}) {
    const gateway = gatewayOf(f);
    const ok = f.order_status === 'Success' && Number(f.amount) === o.amount && f.currency === 'INR';
    const st = ok ? 'paid' : f.order_status === 'Aborted' ? 'cancelled' : 'failed';
    // settle once: only an order still "initiated" changes (a repeated post cannot pay twice or undo a payment)
    const won = await OnlinePayment.findOneAndUpdate({ _id: o._id, status: 'initiated' },
      { $set: { status: st, trackingId: f.tracking_id || null, bankReference: f.bank_ref_no || null, paymentMode: f.payment_mode || null, gatewayMessage: f.status_message || f.failure_message || null, completedAt: new Date() } },
      { returnDocument: 'after', lean: true });
    const about = { orderNumber: o.orderNumber, courseNumber: o.courseNumber, userId: o.userId, email: o.email, amount: o.amount, gateway, details: { purpose: o.purpose, courseTitle: o.courseTitle } };
    if (!ok) {
      const amountWrong = f.order_status === 'Success';
      await logPaymentError({ ...about, stage: 'response', status: amountWrong ? 400 : undefined,
        message: amountWrong ? 'CCAvenue said Success but the amount or currency does not match the order: not accepted'
          : 'Payment ' + st + (f.failure_message || f.status_message ? ': ' + (f.failure_message || f.status_message) : '') });
    } else if (!won && o.status !== 'paid') {
      await logPaymentError({ ...about, stage: 'response', message: 'A paid answer came for an order already marked ' + o.status });
    }
    if (won && ok) await linkBuyer(o).catch((e) => console.error('referral not saved for order ' + o.orderNumber + ':', e.message));
    if (won && ok) await fillProfile(o).catch(() => {}); // the address typed at checkout, for Profile and Admin
    try {
    if (won && ok && givenAlready) {
      await logPaymentError({ ...about, stage: 'after-payment', message: 'Paid for something this learner already has: please refund it' });
    } else if (won && o.purpose === 'program') {
      const sub = fromFlat('registration', o).submission;
      if (isObjectIdText(String(sub))) await WebsiteForm.updateOne({ _id: toObjectId(String(sub)) }, { $set: { paymentStatus: st, paymentTrackingId: f.tracking_id || null, paymentMode: f.payment_mode || null, updatedAt: new Date() } });
      if (ok) await programInvoice(won);
    } else if (won && ok && o.purpose === 'package') {
      await skillPlans.activate({ userId: o.userId, email: o.email, packageCode: o.packageCode, amountPaid: o.amount, couponCode: o.couponCode || undefined, couponDiscount: o.couponDiscount || undefined, paymentMethod: 'CCAvenue' + (f.payment_mode ? ' · ' + f.payment_mode : ''), paymentReference: f.tracking_id || o.orderNumber, orderNumber: o.orderNumber, courses: o.packageCourses || [],
        creditApplied: o.creditApplied || 0, creditFrom: o.creditFrom || null });
    } else if (won && ok && o.purpose === 'registration') {
      await openPaidRegistration(won);
    } else if (won && ok) {
      // enrolledOn as shown on the invoice
      const enrollment = { courseNumber: o.courseNumber, courseTitle: o.courseTitle, transactionId: f.tracking_id, invoiceNumber: await nextInvoiceNumber(), orderNumber: o.orderNumber, enrolledOn: new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }), completedLessons: [], amountPaid: o.amount, listPrice: o.listPrice, couponCode: o.couponCode || '', paymentMethod: 'CCAvenue' + (f.payment_mode ? ' · ' + f.payment_mode : ''), billing: fromFlat('billing', o) };
      // the learner's progress row (the website reads enrolments through it), then the enrolment in learnerEnrollments
      await LearnerProgress.updateOne({ userId: o.userId }, { $set: { updatedAt: new Date() }, $setOnInsert: { lmsData: {} } }, { upsert: true });
      await addEnrollment(o.userId, enrollment);
    }
    } catch (e) {
      // paid, but the enrolment / registration was not saved: the team must finish it by hand
      await logPaymentError({ ...about, stage: 'after-payment', status: 500, message: 'Paid, but saving the enrolment or registration failed: ' + (e && e.message) });
      throw e;
    }
    return { ok, st, won: !!won };
  }

  // GET /api/payments/ccavenue/status/:orderId → { status: paid | pending | failed | unknown } for the payment result page
  // (only the status: the order number is long and random, and nothing else about the order is sent)
  async function orderStatus(orderId) {
    const id = String(orderId || '');
    if (!/^ING[A-Z0-9]{6,40}$/.test(id)) return { status: 'unknown' };
    const o = await OnlinePayment.findOne({ orderNumber: id }, { status: 1 }).lean();
    return { status: !o ? 'unknown' : o.status === 'paid' ? 'paid' : o.status === 'initiated' ? 'pending' : 'failed' };
  }

  // POST /api/payments/errors: a problem the browser met (checkout, a portal page that failed to draw).
  // Anyone may report (a payment can fail before sign-in); 30 reports per 10 minutes from one address.
  async function reportError(ctx, body = {}, ip, userAgent) {
    const key = 'payerr:' + createHash('sha256').update(String(ip || '?')).digest('hex').slice(0, 32);
    const rl = await RateLimit.findOneAndUpdate({ key }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + 600e3) } }, { upsert: true, returnDocument: 'after', lean: true });
    if (rl.expiresAt < new Date()) await RateLimit.deleteOne({ key });
    else if (rl.count > 30) return { saved: false };
    const stage = String(body.stage || '').slice(0, 60);
    if (!/^[a-z][a-z0-9:_-]*$/i.test(stage) || !body.message) throw new ApiError(400, 'stage and message are required', 'bad_request');
    await logPaymentError({ source: 'browser', stage, message: body.message, status: body.status, orderNumber: body.orderNumber, courseNumber: body.courseNumber,
      amount: body.amount, userId: ctx.uid, email: ctx.email || body.email, details: body.details, page: body.page, userAgent });
    return { saved: true };
  }

  const seal = (text) => encrypt(text, cc.workingKey, cc.encryption), open = (hex) => decrypt(hex, cc.workingKey, cc.encryption);
  return { ready, banks, createOrder, createProgramOrder, payPage, handleResponse, settle, seal, open, orderStatus, reportError };
}
