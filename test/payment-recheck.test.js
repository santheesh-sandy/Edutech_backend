// Unfinished payments looked up at CCAvenue (payment-recheck.js). No network: CCAvenue's answer is a stub.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ObjectId } from 'mongodb';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createPaymentService, encrypt, decrypt } from '../src/services/payment.service.js';
import { createPaymentRecheck, readAnswer, statusUrl } from '../src/services/payment-recheck.js';
import { OnlinePayment, PaymentError, Counter, Course, LearnerEnrollment } from '../src/models/index.js';

const WK = 'ABCDEF0123456789ABCDEF0123456789', HOUR = 36e5, NOW = new Date();
const env = { JWT_SECRET: 'y'.repeat(40), CCAVENUE_MERCHANT_ID: '1', CCAVENUE_ACCESS_CODE: 'AC', CCAVENUE_WORKING_KEY: WK };
let mongo, client, asked, answers, recheck, config;

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'ingage_recheck'));
  await Course.create({ courseNumber: 6, courseType: 'portal', title: 'Cyber Security', slug: 'cyber', fee: 4999 });
  config = readConfig(env);
  const payments = createPaymentService({ config });
  recheck = createPaymentRecheck({ config, payments, log: () => {}, fetch: async (url, o) => {
    assert.equal(url, 'https://apitest.ccavenue.com/apis/servlet/DoWebTrans');
    assert.equal(o.body.get('command'), 'orderStatusTracker');
    const no = JSON.parse(decrypt(o.body.get('enc_request'), WK)).order_no; asked.push(no);
    const a = answers[no];
    return new Response(typeof a === 'string' ? a : 'status=0&enc_response=' + encrypt(JSON.stringify(a || { status: '1', error_desc: 'No records found' }), WK) + '\r\n');
  } });
});
after(async () => { client && (await client.close()); mongo && (await mongo.stop()); });
beforeEach(async () => { asked = []; answers = {}; await Promise.all([OnlinePayment, PaymentError, Counter, LearnerEnrollment].map((m) => m.deleteMany({}))); });

const order = (n, hours, o = {}) => OnlinePayment.create({ orderNumber: n, purpose: 'course', userId: new ObjectId(), email: n + '@x.test', courseNumber: 6, courseTitle: 'Cyber Security', amount: 4999, listPrice: 4999, status: 'initiated', createdAt: new Date(NOW - hours * HOUR), ...o });
const paid = (o = {}) => ({ order_status: 'Shipped', order_amt: 4999, order_currncy: 'INR', reference_no: '3110', order_bank_ref_no: 'UTR1', order_option_type: 'OPTUPI', ...o });
const at = (hours) => new Date(+NOW + hours * HOUR);
const state = async (n) => (await OnlinePayment.findOne({ orderNumber: n }).lean()).status;

test('a paid order whose answer never came back opens the course by itself, once', async () => {
  const o = await order('P1', 1.5); await order('NEW', 0.1); await order('OLD', 24 * 6); await order('DONE', 2, { status: 'paid' });
  answers.P1 = paid();
  assert.deepEqual(await recheck.runDue(NOW), { checked: 1, paid: 1, closed: 0 });
  assert.deepEqual(asked, ['P1'], 'not the one just made, the old one or the settled one');
  const s = await OnlinePayment.findOne({ orderNumber: 'P1' }).lean();
  assert.deepEqual([s.status, s.trackingId, s.bankReference, s.paymentMode], ['paid', '3110', 'UTR1', 'UPI']);
  const e = await LearnerEnrollment.find({ userId: o.userId }).lean();
  assert.equal(e.length, 1); assert.equal(e[0].amountPaid, 4999); assert.equal(e[0].orderNumber, 'P1');
  await recheck.runDue(at(1)); assert.equal(asked.length, 2, 'only NEW is asked now'); assert.equal(await LearnerEnrollment.countDocuments(), 1);
});

test('not paid: asked at 20 minutes, 1 hour, 6 hours, 1 day and 3 days; closed only after a day', async () => {
  await order('F1', 0.5); await order('N1', 0.5); answers.F1 = { order_status: 'Unsuccessful', order_amt: 4999 };
  for (const h of [0, 0.2, 1, 2, 6, 12]) await recheck.runDue(at(h));
  assert.equal(asked.filter((x) => x === 'F1').length, 3); assert.equal(await state('F1'), 'initiated', 'the learner may still be paying');
  await recheck.runDue(at(25)); assert.equal(await state('F1'), 'failed');
  await recheck.runDue(at(80)); await recheck.runDue(at(200));
  assert.equal(asked.filter((x) => x === 'N1').length, 5); assert.equal(await state('N1'), 'initiated');
});

test('another amount is never accepted, and a second payment for the same course is reported for a refund', async () => {
  await order('A1', 2); answers.A1 = paid({ order_amt: 1 });
  await order('Z1', 2); answers.Z1 = paid({ order_amt: undefined });
  await recheck.runDue(NOW);
  assert.equal(await state('A1'), 'failed'); assert.equal(await state('Z1'), 'initiated', 'an answer without the amount changes nothing');
  assert.equal(await LearnerEnrollment.countDocuments(), 0);
  const o = await order('B1', 3); answers.B1 = paid(); await recheck.runDue(NOW);
  await LearnerEnrollment.updateOne({ userId: o.userId }, { $set: { progressPercent: 40 } });
  await order('B2', 2, { userId: o.userId }); answers.B2 = paid(); await recheck.runDue(NOW);
  assert.equal(await state('B2'), 'paid');
  assert.equal((await LearnerEnrollment.findOne({ userId: o.userId }).lean()).orderNumber, 'B1', 'the course and its progress stay');
  assert.ok(await PaymentError.findOne({ orderNumber: 'B2', message: /refund/ }));
});

test('CCAvenue refuses the server: nothing changes, Admin is told once a day, and it is tried again', async () => {
  await order('R1', 2); await order('R2', 2); answers.R1 = answers.R2 = 'status=1&enc_response=Access_code: Invalid Parameter&enc_error_code=51407';
  await recheck.runDue(NOW); await recheck.runDue(at(0.2));
  assert.deepEqual(asked, ['R1', 'R1']); assert.equal(await state('R1'), 'initiated');
  const log = await PaymentError.find({ stage: 'recheck' }).lean();
  assert.equal(log.length, 1); assert.match(log[0].message, /51407.*IP address/);
  answers.R1 = answers.R2 = paid(); assert.equal((await recheck.runDue(at(0.4))).paid, 2);
});

test('settings: on by default, CCAVENUE_RECHECK=off, live and test addresses', async () => {
  assert.equal(config.ccavenue.recheck, true); assert.equal(readConfig({ ...env, CCAVENUE_RECHECK: 'off' }).ccavenue.recheck, false);
  assert.equal(statusUrl(true), 'https://api.ccavenue.com/apis/servlet/DoWebTrans');
  assert.equal(readAnswer('status=0&enc_response=' + encrypt('{"Order_Status_Result":{"order_status":"Shipped"}}', WK), (h) => decrypt(h, WK)).order_status, 'Shipped');
  assert.throws(() => readAnswer('<html>', String), /refused/);
  await order('X1', 2); const off = readConfig({ ...env, CCAVENUE_RECHECK: 'off' });
  await createPaymentRecheck({ config: off, payments: createPaymentService({ config: off }), fetch: () => assert.fail('asked') }).runDue(NOW);
});
