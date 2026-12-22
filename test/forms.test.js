// Website forms API (/api/forms) and program registration payments, against a temporary in-memory MongoDB:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { encrypt, decrypt } from '../src/services/payment.service.js';
import { WebsiteForm, RateLimit } from '../src/models/index.js';

const ORIGIN = 'http://localhost:5173';
const WK = 'ABCDEF0123456789ABCDEF0123456789';
let mongo, client, server, base, config, mailer, learner;

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'ingage_forms'));
  config = readConfig({
    JWT_SECRET: 'z'.repeat(40), ALLOWED_ORIGINS: ORIGIN, PUBLIC_API_URL: 'http://127.0.0.1:0', SITE_URL: 'https://site.test', CCAVENUE_PUBLIC_URL: 'https://site.test/', FORM_NOTIFY_EMAIL: 'team@example.test',
    CCAVENUE_MERCHANT_ID: '123456', CCAVENUE_ACCESS_CODE: 'AVTEST00AA00AA', CCAVENUE_WORKING_KEY: WK, FORM_RATE_LIMIT: '8',
  });
  mailer = createMailer(config, () => {});
  const { app } = createApp({ config, mailer, log: () => {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  config.publicUrl = base;
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

async function call(path, { method = 'POST', body, token, form } = {}) {
  const h = { Origin: ORIGIN };
  if (token) h.Authorization = 'Bearer ' + token;
  let b;
  if (form) { h['Content-Type'] = 'application/x-www-form-urlencoded'; b = new URLSearchParams(form).toString(); }
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await fetch(base + path, { method, headers: h, body: b, redirect: 'manual' });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  const out = { status: r.status, body: j, headers: r.headers };
  out.body = withTokens(out);
  return out;
}
// the login is in HttpOnly cookies only: read them from Set-Cookie so tests can call the API as that browser
function cookiesOf(r) {
  const o = {};
  for (const c of (r.headers.getSetCookie ? r.headers.getSetCookie() : [])) { const [kv] = c.split(';'); const i = kv.indexOf('='); o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); }
  return o;
}
const withTokens = (res) => { const c = cookiesOf(res); return res.body && typeof res.body == 'object' && c.ig_at ? { ...res.body, access_token: c.ig_at, refresh_token: c.ig_rt } : res.body; };

// sign-up does not sign in: sign up, then log in
const signup = async (email) => { await call('/auth/v1/signup', { body: { email, password: 'Passw0rd1' } }); return (await call('/auth/v1/login', { body: { email, password: 'Passw0rd1' } })).body; };

test('contact form: anyone submits; staff are emailed; it is saved', async () => {
  learner = await signup('someone@example.test');
  const r = await call('/api/forms', { body: { type: 'contact', subject: 'Contact – Asha', page: '/contact-us', fields: { 'Full name': 'Asha K', Email: 'asha@example.test', Phone: '9876543210', Message: 'Need details on PCB course' } } });
  assert.equal(r.status, 201);
  assert.ok(r.body.id);
  const mail = mailer.sent.at(-1);
  assert.equal(mail.to, 'team@example.test');
  assert.equal(mail.replyTo, 'asha@example.test');
  assert.match(mail.text, /PCB course/);
});

test('forms: bad input is refused with a clear message', async () => {
  assert.equal((await call('/api/forms', { body: { type: 'contact' } })).status, 400, 'no fields');
  assert.equal((await call('/api/forms', { body: { type: 'contact', fields: { Message: 'hi' } } })).status, 400, 'no email or phone');
  const bad = await call('/api/forms', { body: { type: 'contact', fields: { Email: 'not-an-email', Message: 'x' } } });
  assert.equal(bad.status, 400); assert.match(bad.body.message, /valid email/);
  const file = await call('/api/forms', { body: { type: 'apply', fields: { Email: 'a@example.test' }, attachment: { name: 'cv.exe', data: 'TVo=' } } });
  assert.equal(file.status, 415);
  const pic = await call('/api/forms', { body: { type: 'contact', fields: { Email: 'pic@example.test', Message: 'see picture' }, attachment: { name: 'Screen shot.JPG', data: Buffer.from([0xff, 0xd8, 0xff]).toString('base64') } } });
  assert.equal(pic.status, 201, 'Contact accepts a picture, as the website allows');
  // a bot that fills the hidden field gets "ok" and nothing is stored
  const bot = await call('/api/forms', { body: { type: 'contact', company_website: 'spam.biz', fields: { Email: 'bot@example.test' } } });
  assert.equal(bot.status, 201); assert.equal(bot.body.id, null);
});

test('apply form with a CV: saved, and staff get the file in the email', async () => {
  const pdf = Buffer.from('%PDF-1.4\n% test cv\n');
  const r = await call('/api/forms', { body: { type: 'apply', subject: 'Application – Ravi', fields: { Name: 'Ravi', Email: 'Ravi@Example.test', 'Position': 'Intern' }, attachment: { name: 'Ravi CV.pdf', data: pdf.toString('base64') } } });
  assert.equal(r.status, 201);
  const saved = await WebsiteForm.findById(r.body.id).lean();
  assert.equal(saved.email, 'ravi@example.test'); assert.equal(saved.answers.Position, 'Intern'); assert.equal(saved.attachmentName, 'Ravi CV.pdf');
  const mail = mailer.sent.at(-1);
  assert.match(mail.text, /Attachment: Ravi CV\.pdf \(in this email\)/);
  assert.equal(mail.attachments.length, 1); assert.equal(mail.attachments[0].filename, 'Ravi CV.pdf');
  assert.equal(mail.attachments[0].contentType, 'application/pdf'); assert.ok(mail.attachments[0].content.equals(pdf));
  assert.equal((await call('/storage/v1/object/sign/form-files/' + r.body.id + '/Ravi%20CV.pdf', { body: { expiresIn: 60 }, token: learner.access_token })).status, 404, 'not reachable through the storage API');
});

test('program registration: saved, ₹2499 CCAvenue order, pay page posts to CCAvenue, success marks it paid', async () => {
  const r = await call('/api/forms', { body: { type: 'program_registration', subject: 'Program Registration – Google Data Analytics Program – Meena', fields: { Program: 'Google Data Analytics Program', 'Full name': 'Meena', Email: 'meena@example.test', 'WhatsApp number': '9876501234', 'College / Institution': 'ABC College' } } });
  assert.equal(r.status, 201);
  assert.equal(r.body.payment.amount, 2499);
  assert.equal(new URL(r.body.payment.payUrl).origin, 'https://site.test');
  assert.match(r.body.payment.payUrl, /\/api\/payments\/ccavenue\/pay\/ING/);
  const page = await call(new URL(r.body.payment.payUrl).pathname, { method: 'GET' });
  assert.equal(page.status, 200);
  assert.match(page.body, /action="https:\/\/test\.ccavenue\.com/);
  assert.match(page.body, /name="encRequest" value="[0-9a-f]+"/);
  const encrypted = page.body.match(/name="encRequest" value="([0-9a-f]+)"/)[1];
  const fields = new URLSearchParams(decrypt(encrypted, WK));
  assert.equal(fields.get('redirect_url'), 'https://site.test/api/payments/ccavenue/response');
  assert.equal(fields.get('cancel_url'), fields.get('redirect_url'));
  assert.match(page.headers.get('content-security-policy'), /form-action https:\/\/\*\.ccavenue\.com/);
  const enc = encrypt(new URLSearchParams({ order_id: r.body.payment.orderId, order_status: 'Success', amount: '2499.00', currency: 'INR', tracking_id: '3130001', payment_mode: 'UPI' }).toString(), WK);
  const back = await call('/api/payments/ccavenue/response', { form: { encResp: enc } });
  assert.equal(back.status, 303);
  assert.match(back.headers.get('location'), /^https:\/\/site\.test\/payment-success\?order_id=ING\w+&kind=program$/);
  const one = await WebsiteForm.findById(r.body.id).lean();
  assert.equal(one.paymentStatus, 'paid');
  assert.equal(one.paymentTrackingId, '3130001');
  assert.equal((await call(new URL(r.body.payment.payUrl).pathname, { method: 'GET' })).status, 410, 'a paid order cannot be paid again');
  assert.equal((await call('/api/payments/ccavenue/pay/NOPE', { method: 'GET' })).status, 404);
});

test('forms: one address cannot flood the inbox', async () => {
  await RateLimit.deleteMany({});
  let last;
  for (let i = 0; i < 9; i++) last = await call('/api/forms', { body: { type: 'contact', fields: { Email: `f${i}@example.test`, Message: 'x' } } });
  assert.equal(last.status, 429);
  await RateLimit.deleteMany({});
});
