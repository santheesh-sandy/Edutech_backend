// Orders still "initiated" (the learner paid but the browser never came back, or left the payment page) are looked up at
// CCAvenue by the server itself, so a paid order opens its course or package without anybody doing anything.
//   runDue(now)   asks CCAvenue about the orders that are due → { checked, paid, closed }
//   start()       every 10 minutes (server.js)
// Each order is asked about 20 minutes, 1 hour, 6 hours, 1 day and 3 days after it was made, never later. A payment that did
// not go through is marked failed / cancelled only after a day: until then the learner may still be paying.
// CCAvenue's "Order Status" API (command orderStatusTracker) answers only servers whose IP address CCAvenue has registered
// for the merchant. When it refuses, no order changes and Admin → Payment errors says why, once a day.
// CCAVENUE_RECHECK=off switches this off.
import { OnlinePayment, Counter } from '../models/index.js';
import { hasEnrollment } from '../models/learner-enrollments.js';
import { logPaymentError } from './payment-errors.js';

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR, NAME = 'paymentRecheckError';
export const AGES = [20 * MIN, HOUR, 6 * HOUR, DAY, 3 * DAY];
const LAST = 4 * DAY, BATCH = 25;
export const statusUrl = (live) => `https://${live ? 'api' : 'apitest'}.ccavenue.com/apis/servlet/DoWebTrans`;

const PAID = /^(successful|success|shipped)$/i;
const CANCELLED = /^(aborted|cancelled|auto-?cancelled)$/i;
const FAILED = /^(unsuccessful|failure|invalid|fraud|auto-?reversed|system refund|refunded|chargeback)$/i;
const MODE = { OPTUPI: 'UPI', OPTNBK: 'Net Banking', OPTCRDC: 'Credit Card', OPTDBCRD: 'Debit Card', OPTWLT: 'Wallet' };
const dueStep = (o, now) => AGES.filter((a) => now - new Date(o.createdAt) >= a).length;

// the server's answer (status=0&enc_response=…) → the fields of the order. Throws when CCAvenue refused the question itself.
export function readAnswer(text, decryptText) {
  const p = new URLSearchParams(String(text || '').trim()), enc = String(p.get('enc_response') || '').trim();
  if (p.get('status') !== '0') throw new Error('CCAvenue refused the status request: ' + (enc || String(text || 'no answer')).slice(0, 200) + (p.get('enc_error_code') ? ' (' + p.get('enc_error_code') + ')' : ''));
  const d = JSON.parse(decryptText(enc)), a = d.Order_Status_Result || d;
  if (!a.order_status && a.error_desc && !/no record/i.test(a.error_desc)) throw new Error('CCAvenue refused the status request: ' + String(a.error_desc).slice(0, 200));
  return a;
}

export function createPaymentRecheck({ config, payments, fetch: doFetch, log = console.log }) {
  const cc = config.ccavenue;
  const on = () => payments.ready() && cc.recheck;

  async function ask(orderNumber) {
    const body = new URLSearchParams({ enc_request: payments.seal(JSON.stringify({ reference_no: '', order_no: orderNumber })), access_code: cc.accessCode, command: 'orderStatusTracker', request_type: 'JSON', response_type: 'JSON', version: '1.2' });
    const r = await (doFetch || globalThis.fetch)(statusUrl(cc.live), { method: 'POST', body, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('CCAvenue answered with HTTP ' + r.status);
    return readAnswer(await r.text(), payments.open);
  }

  // paid twice: the learner has the course, or paid for the same package with another order since
  async function hasItAlready(o) {
    if (o.purpose === 'course') return hasEnrollment(o.userId, o.courseNumber);
    if (o.purpose !== 'package') return false;
    return !!(await OnlinePayment.exists({ _id: { $ne: o._id }, purpose: 'package', userId: o.userId, packageCode: o.packageCode, status: 'paid', completedAt: { $gte: o.createdAt } }));
  }

  async function check(o, a, now) {
    const status = String(a.order_status || '').trim();
    if (!status) return ''; // not known at CCAvenue: the learner never reached the payment page
    const fields = { order_id: o.orderNumber, amount: a.order_amt, currency: a.order_currncy || a.order_currency || 'INR', tracking_id: a.reference_no && String(a.reference_no), bank_ref_no: a.order_bank_ref_no,
      payment_mode: MODE[a.order_option_type] || a.order_option_type, status_message: a.order_bank_response };
    if (PAID.test(status)) {
      if (!(Number(a.order_amt) > 0)) return ''; // never marked without the amount
      const r = await payments.settle(o, { ...fields, order_status: 'Success' }, { givenAlready: await hasItAlready(o) });
      return r.won && r.ok ? 'paid' : '';
    }
    const st = CANCELLED.test(status) ? 'cancelled' : FAILED.test(status) ? 'failed' : null;
    if (!st || now - new Date(o.createdAt) < DAY) return '';
    const r = await OnlinePayment.updateOne({ _id: o._id, status: 'initiated' }, { $set: { status: st, trackingId: fields.tracking_id || null, paymentMode: fields.payment_mode || null, gatewayMessage: 'CCAvenue: ' + status, completedAt: now } });
    return r.modifiedCount ? 'closed' : '';
  }

  // the reason is told once a day, not every 10 minutes
  async function refused(e, now) {
    const c = await Counter.findOne({ name: NAME }).lean();
    if (c && now - c.value < DAY) return;
    await Counter.updateOne({ name: NAME }, { $set: { value: +now } }, { upsert: true });
    await logPaymentError({ stage: 'recheck', message: 'Unfinished payments could not be rechecked: ' + e.message + '. Ask CCAvenue to switch on the Order Status API and to register this server\'s IP address.' });
  }

  async function runDue(now = new Date()) {
    const out = { checked: 0, paid: 0, closed: 0 };
    if (!on()) return out;
    const rows = await OnlinePayment.find({ status: 'initiated', createdAt: { $gt: new Date(now - LAST), $lte: new Date(now - AGES[0]) } }).sort({ createdAt: 1 }).lean();
    for (const o of rows.filter((x) => dueStep(x, now) > (x.recheckCount || 0)).slice(0, BATCH)) {
      // claimed first, so two servers never ask about the same order
      const before = o.recheckCount || 0;
      const mine = await OnlinePayment.updateOne({ _id: o._id, status: 'initiated', recheckCount: before || { $in: [null, 0] } }, { $set: { recheckCount: dueStep(o, now), recheckedAt: now } });
      if (!mine.modifiedCount) continue;
      let answer;
      try {
        answer = await ask(o.orderNumber);
        if (answer.order_no && String(answer.order_no) !== o.orderNumber) throw new Error('CCAvenue answered about another order');
      } catch (e) {
        await OnlinePayment.updateOne({ _id: o._id, status: 'initiated' }, { $set: { recheckCount: before } });
        await refused(e, now);
        break; // the next orders would get the same answer: try again in 10 minutes
      }
      out.checked++;
      // a problem while opening what was paid is already in Admin → Payment errors (settle)
      const r = await check(o, answer, now).catch((e) => { log('[payments] order ' + o.orderNumber + ': ' + e.message); return ''; });
      if (r) out[r]++;
    }
    return out;
  }

  function start() {
    if (!on()) return null;
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try { const r = await runDue(); if (r.paid || r.closed) log(`[payments] rechecked ${r.checked}: ${r.paid} paid, ${r.closed} closed`); } catch (e) { log('[payments] recheck failed: ' + (e && e.message)); } finally { busy = false; }
    };
    tick();
    const t = setInterval(tick, 10 * MIN);
    t.unref();
    return t;
  }
  return { runDue, start };
}
