// Website forms: Contact, Apply, Careers, Internships, course and Centre of Excellence enquiries, program registrations.
// Every submission is saved in MongoDB (websiteFormSubmissions); an attached CV goes to GridFS bucket formAttachmentFiles (no API reads it).
// Staff get an email with the answers and the attached file for each one (FORM_NOTIFY_EMAIL). A program registration can go on to a CCAvenue payment.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { bucket } from '../config/database.js';
import { WebsiteForm, RateLimit } from '../models/index.js';
import { newId, toObjectId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';
import { okEmail } from '../utils/helpers.js';
import { matchesType } from './storage.service.js';

const FORM_TYPES = ['contact', 'apply', 'career', 'internship', 'course_enquiry', 'coe', 'program_registration', 'other'];
// what the website's upload fields accept (CVs: PDF/DOC/DOCX; Contact also takes a picture)
const FILE_TYPES = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
const MAX_FILE = 10 * 1024 * 1024;
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const pick = (fields, re) => { const k = Object.keys(fields).find((x) => re.test(x)); return k ? fields[k] : ''; };

export function createFormService({ config, mailer, payments }) {
  // at most FORM_RATE_LIMIT (default 30) submissions per 10 minutes from one address: stops floods, while a college lab
  // where many students share one internet address can still register together
  async function limit(ip) {
    const key = 'form:' + createHash('sha256').update(String(ip || '?')).digest('hex').slice(0, 32);
    const doc = await RateLimit.findOneAndUpdate({ key }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + 600e3) } }, { upsert: true, returnDocument: 'after', lean: true });
    if (doc.expiresAt < new Date()) { await RateLimit.deleteOne({ key }); return; }
    if (doc.count > config.formRateLimit) throw new ApiError(429, 'Too many submissions. Please try again in a few minutes.', 'rate_limited');
  }

  function clean(body) {
    const type = FORM_TYPES.includes(body.type) ? body.type : 'other';
    const src = body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? body.fields : null;
    if (!src) throw new ApiError(400, 'fields is required: { "Label": "value", … }', 'bad_request');
    const fields = {};
    for (const [k, v] of Object.entries(src).slice(0, 40)) {
      const key = clip(k, 100).replace(/[.$]/g, '_'), val = clip(typeof v === 'object' ? JSON.stringify(v) : v, 5000);
      if (key && val) fields[key] = val;
    }
    const email = clip(body.email || pick(fields, /e-?mail/i), 320).toLowerCase();
    const phone = clip(body.phone || pick(fields, /phone|mobile|whatsapp|contact no/i), 30);
    const name = clip(body.name || pick(fields, /^(full )?name$|your name|student name|contact person|^name/i), 120);
    if (email && !okEmail(email)) throw new ApiError(400, 'Please enter a valid email address.', 'bad_email');
    if (!email && !phone) throw new ApiError(400, 'Please give an email address or a phone number.', 'no_contact');
    if (!Object.keys(fields).length) throw new ApiError(400, 'The form is empty.', 'bad_request');
    return { formType: type, answers: fields, email, phone, name, subject: clip(body.subject, 200) || type, pageUrl: clip(body.page, 300) };
  }

  async function saveFile(id, f) {
    if (!f) return null;
    const name = clip(f.name, 150).replace(/[\\/\0]/g, '_');
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (!FILE_TYPES[ext]) throw new ApiError(415, 'Please attach a PDF, DOC, DOCX, PNG or JPG file.', 'bad_file');
    const data = Buffer.from(String(f.data || '').replace(/^data:[^,]*,/, ''), 'base64');
    if (!data.length) throw new ApiError(400, 'The attached file is empty.', 'bad_file');
    if (data.length > MAX_FILE) throw new ApiError(413, 'The file must be under 10 MB.', 'file_too_large');
    if (!matchesType(FILE_TYPES[ext], data)) throw new ApiError(415, 'The file content does not match its type. Please attach a real PDF, DOC, DOCX, PNG or JPG.', 'bad_file');
    const gb = bucket('form-files'), up = gb.openUploadStream(id + '/' + name, { contentType: FILE_TYPES[ext], metadata: { formId: id } });
    await new Promise((ok, bad) => Readable.from(data).pipe(up).on('finish', ok).on('error', bad));
    return { data, saved: { attachmentFileId: String(up.id), attachmentName: name, attachmentSize: data.length, attachmentType: FILE_TYPES[ext] } };
  }

  function notify(d, file) {
    if (!config.formNotifyTo) return;
    const lines = Object.entries(d.answers).map(([k, v]) => `${k}: ${v}`);
    if (d.attachmentName) lines.push(`Attachment: ${d.attachmentName} (in this email)`);
    if (d.paymentOrderNumber) lines.push(`Payment: ₹${d.paymentAmount} by CCAvenue, order ${d.paymentOrderNumber} (status ${d.paymentStatus})`);
    mailer.send({ to: config.formNotifyTo, replyTo: d.email || undefined, subject: `[Website] ${d.subject}`, text: lines.join('\n') + `\n\nPage: ${d.pageUrl || '-'}\nId: ${d._id}`,
      ...(file ? { attachments: [{ filename: d.attachmentName, content: file.data, contentType: d.attachmentType }] } : {}) })
      .catch((e) => console.error('form email failed:', e.message));
  }

  async function submit(ctx, body = {}, ip) {
    if (clip(body.company_website || body.honeypot, 200)) return { id: null, ok: true }; // bots fill the hidden field
    const c = clean(body);
    await limit(ip);
    const _id = newId(), id = String(_id), now = new Date();
    const file = await saveFile(id, body.attachment);
    const d = { _id, ...c, ...(file ? file.saved : {}), status: 'new', createdAt: now, updatedAt: now, userId: toObjectId(ctx.uid) };
    let pay = null;
    // program registration: start a CCAvenue payment when online payments are set up
    if (c.formType === 'program_registration' && payments.ready() && config.programFee > 0) {
      pay = await payments.createProgramOrder({ submission: id, name: c.name, email: c.email, phone: c.phone, program: pick(c.answers, /^program$/i) || c.subject, college: pick(c.answers, /college|institution/i) });
      if (pay) Object.assign(d, { paymentOrderNumber: pay.orderId, paymentAmount: pay.amount, paymentStatus: 'initiated' });
    }
    await WebsiteForm.collection.insertOne(d);
    notify(d, file);
    return { id, ok: true, ...(pay ? { payment: { orderId: pay.orderId, amount: pay.amount, payUrl: pay.payUrl } } : {}) };
  }

  return { submit };
}
