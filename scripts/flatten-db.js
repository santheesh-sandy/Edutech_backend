// One-time change of the new database to the fully flat shape (safe to run again: flat documents are left as they are).
//   courses           content: { title, … }                → title, … as top-level fields
//   learnerProfiles   resume: { filePath, fileName, extractedDetails } → resumeFilePath, resumeFileName, resumeDetails
//   learnerQuestions  answer: { text, answeredBy, answeredAt } → answerText, answeredBy, answeredAt
//   upiQrPayments        decision: { decidedBy, decidedAt, note } → decidedBy, decidedAt, decisionNote
//   ccavenuePayments    gateway: { trackingId, bankReference, paymentMode, message } → trackingId, bankReference, paymentMode, gatewayMessage
//   websiteFormSubmissions      attachment: {…}, payment: {…}         → attachmentFileId/Name/Size/Type, paymentOrderNumber/Amount/Status/TrackingId, paymentMode
//   courses           curriculum / capstoneProjects lists   → courseModules, courseLessons, courseQuizQuestions, courseCapstoneProjects
//                     salaryRanges [[role, from, to]]       → [{ jobRole, minLakhs, maxLakhs }]
//   npm run flatten-db            (database in MONGODB_DB)
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { createRequire } from 'node:module';
import { splitParts, saveParts } from '../src/models/course-parts.js';
const upgrade = createRequire(import.meta.url)('./upgrade-content.cjs');

loadDotEnv();
const config = readConfig();
const { conn } = await connect(config.mongoUri, config.dbName);
const db = conn.getClient().db(config.dbName);

const RULES = [
  ['courses', 'content', null],
  ['learnerProfiles', 'resume', { filePath: 'resumeFilePath', fileName: 'resumeFileName', extractedDetails: 'resumeDetails' }],
  ['learnerQuestions', 'answer', { text: 'answerText', answeredBy: 'answeredBy', answeredAt: 'answeredAt' }],
  ['upiQrPayments', 'decision', { decidedBy: 'decidedBy', decidedAt: 'decidedAt', note: 'decisionNote' }],
  ['ccavenuePayments', 'gateway', { trackingId: 'trackingId', bankReference: 'bankReference', paymentMode: 'paymentMode', message: 'gatewayMessage' }],
  ['websiteFormSubmissions', 'attachment', { fileId: 'attachmentFileId', fileName: 'attachmentName', sizeBytes: 'attachmentSize', mimeType: 'attachmentType' }],
  ['websiteFormSubmissions', 'payment', { orderNumber: 'paymentOrderNumber', amount: 'paymentAmount', status: 'paymentStatus', trackingId: 'paymentTrackingId', paymentMode: 'paymentMode' }],
];
try {
  for (const [coll, field, names] of RULES) {
    let n = 0;
    for (const d of await db.collection(coll).find({ [field]: { $exists: true } }).toArray()) {
      const inner = d[field] && typeof d[field] === 'object' && !Array.isArray(d[field]) ? d[field] : {};
      const set = {};
      for (const [k, v] of Object.entries(inner)) set[names ? names[k] || field + k[0].toUpperCase() + k.slice(1) : k] = v;
      await db.collection(coll).updateOne({ _id: d._id }, Object.keys(set).length ? { $set: set, $unset: { [field]: '' } } : { $unset: { [field]: '' } });
      n++;
    }
    console.log(`${coll.padEnd(17)} ${field.padEnd(10)} → flat: ${n} documents`);
  }
  // course lists of objects → their own collections
  let c = 0;
  for (const d of await db.collection('courses').find({ $or: [{ curriculum: { $exists: true } }, { capstoneProjects: { $exists: true } }, { 'salaryRanges.0': { $type: 'array' } }] }).toArray()) {
    const { _id, courseNumber, isDeleted, isBuiltIn, updatedAt, updatedBy, moduleCount, capstoneCount, ...content } = d;
    const { course, parts } = splitParts(upgrade(content), _id, courseNumber);
    await db.collection('courses').replaceOne({ _id }, { courseNumber, ...course, isDeleted, isBuiltIn, updatedAt, updatedBy });
    await saveParts(_id, parts);
    c++;
  }
  console.log(`courses           lists      → own collections: ${c} courses`);
} finally { await conn.close(); }
