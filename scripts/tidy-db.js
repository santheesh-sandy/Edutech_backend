// Puts an existing database in order, in one go:
//   1. the old mixed "registrationsAndStudents" records → studentRecords, courseBatches, collegeRegistrations (split-records.js)
//   2. old short field names → the full names (rename-fields.js)
//   3. leftovers of accounts that no longer exist (sign-ins, profiles, progress, results …) are counted and KEPT.
//      Only with --remove-leftovers are they deleted, for good.
//      Payments and payment errors are the business's accounts: they always stay.
//   4. nested blocks (billing, registration, gateway, details, linked accounts) → plain fields of the same record;
//      courses opened with a package show the package's invoice (not ₹0); addresses given with a payment fill empty profiles
//   5. indexes as the models declare them; empty collections nothing uses any more are dropped
//   6. links of module progress, quiz results and certificates worked out again
//   npm run tidy:db               shows what would change, changes nothing
//   npm run tidy:db -- --apply    does it, deletes no record. Safe to run again.
import { pathToFileURL } from 'node:url';
import {
  ALL_MODELS, User, LoginSession, EmailLink, LearnerProfile, LearnerProgress, LearnerQuestion, LearnerQuizResult, LearnerResume, LearnerJobApplication,
  LearnerCertificate, OnlinePayment, PaymentError, LearnerEnrollment, LearnerModuleProgress, LearnerSubscription, CourseModule,
  SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt,
} from '../src/models/index.js';
import { relinkAll } from '../src/models/learner-enrollments.js';
import { bucket } from '../src/config/database.js';
import { toFlat, isNested } from '../src/models/flat-fields.js';
import { packageInvoice, profileGaps, fillProfile } from '../src/services/package-invoice.js';
import { splitRecords } from './split-records.js';
import { renameCourseFields } from './rename-fields.js';

const OWNED = [LoginSession, EmailLink, LearnerProfile, LearnerProgress, LearnerQuestion, LearnerQuizResult, LearnerResume, LearnerJobApplication, LearnerCertificate,
  LearnerEnrollment, LearnerModuleProgress, LearnerSubscription, SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt];
const NOT_USED = ['upiQrPayments', 'courseMediaFiles'];

export async function removeLeftovers({ apply = false, remove = false, log = () => {} } = {}) {
  const have = new Set((await User.collection.distinct('_id')).map(String));
  if (!have.size) { log('no accounts at all: nothing removed (is this the right database?)'); return 0; }
  const word = remove ? 'remove  ' : 'kept    ';
  apply = apply && remove;
  let n = 0;
  for (const M of OWNED) {
    const gone = (await M.collection.distinct('userId')).filter((id) => id != null && !have.has(String(id)));
    if (!gone.length) continue;
    const count = await M.collection.countDocuments({ userId: { $in: gone } });
    n += count; log(`${word} ${count} from ${M.collection.collectionName} (${gone.length} deleted account${gone.length > 1 ? 's' : ''})`);
    if (apply) await M.collection.deleteMany({ userId: { $in: gone } });
  }
  // module progress of a course the learner is no longer enrolled in
  const enrolled = new Set((await LearnerEnrollment.collection.distinct('_id')).map(String));
  const orphans = (await LearnerModuleProgress.collection.find({ enrollmentId: { $ne: null } }, { projection: { userId: 1, enrollmentId: 1 } }).toArray())
    .filter((p) => have.has(String(p.userId)) && !enrolled.has(String(p.enrollmentId))).map((p) => p._id);
  if (orphans.length) { n += orphans.length; log(`${word} ${orphans.length} from learnerModuleProgress (no longer enrolled in the course)`); }
  if (apply && orphans.length) await LearnerModuleProgress.collection.deleteMany({ _id: { $in: orphans } });
  // resume files are "<userId>/resume.<ext>"
  const files = (await bucket('resumes').find({}).toArray()).filter((f) => /^[0-9a-f]{24}\//.test(f.filename) && !have.has(f.filename.slice(0, 24)));
  if (files.length) { n += files.length; log(`${word} ${files.length} resume file(s) of deleted accounts`); }
  if (apply) for (const f of files) await bucket('resumes').delete(f._id);
  return n;
}

// { billing: { name, city } } → { billingName, billingCity }, in the records themselves
const FLAT = [[OnlinePayment, { billing: 'billing', registration: 'registration' }], [LearnerEnrollment, { billing: 'billing' }], [PaymentError, { gateway: 'gateway', details: 'detail' }]];
export async function flattenRecords({ apply = false, log = () => {} } = {}) {
  let n = 0;
  for (const [M, blocks] of FLAT) {
    const keys = Object.keys(blocks), rows = await M.collection.find({ $or: keys.map((k) => ({ [k]: { $exists: true } })) }).toArray();
    if (!rows.length) continue;
    n += rows.length; log(`flatten  ${rows.length} in ${M.collection.collectionName} (${keys.join(', ')})`);
    if (!apply) continue;
    for (const d of rows) {
      const set = {}, unset = {};
      for (const k of keys) if (k in d && (d[k] == null || isNested(d[k]))) { Object.assign(set, toFlat(blocks[k], d[k])); unset[k] = ''; }
      for (const k of Object.keys(set)) if (d[k] !== undefined) delete set[k]; // saved flat already: that one counts
      if (Object.keys(unset).length) await M.collection.updateOne({ _id: d._id }, { ...(Object.keys(set).length ? { $set: set } : {}), $unset: unset });
    }
  }
  const users = await User.collection.find({ 'linkedAccounts.provider': { $exists: true } }).toArray();
  if (users.length) { n += users.length; log(`flatten  ${users.length} in users (linkedAccounts)`); }
  if (apply) for (const u of users) {
    const google = u.linkedAccounts.find((a) => a && a.provider === 'google');
    await User.collection.updateOne({ _id: u._id }, { $set: { linkedAccounts: [...new Set(u.linkedAccounts.map((a) => (typeof a === 'string' ? a : a.provider)).filter(Boolean))],
      ...(google ? { googleAccountId: google.providerUserId || null, googleLinkedAt: google.linkedAt || null } : {}) } });
  }
  return n;
}

// a course opened with a package shows what was paid for the package
export async function fixPackageInvoices({ apply = false, log = () => {} } = {}) {
  let n = 0;
  for (const e of await LearnerEnrollment.collection.find({ packageCode: { $type: 'string' } }).toArray()) {
    const s = await LearnerSubscription.collection.findOne({ userId: e.userId, coursesUnlocked: e.courseNumber, packageCode: e.packageCode, ...(e.orderNumber ? { orderNumber: e.orderNumber } : {}) }, { sort: { createdAt: -1 } });
    if (!s) continue;
    const { billing, ...paid } = await packageInvoice(s), set = { ...paid, ...(e.billingName ? {} : toFlat('billing', billing)) };
    for (const k of Object.keys(set)) if (e[k] === set[k] || (set[k] === '' && e[k] == null)) delete set[k];
    if (!Object.keys(set).length) continue;
    n++; log(`invoice  ${e.invoiceNumber || e._id}: course ${e.courseNumber}, ₹${e.amountPaid || 0} → ₹${paid.amountPaid}`);
    if (apply) await LearnerEnrollment.collection.updateOne({ _id: e._id }, { $set: { ...set, updatedAt: new Date() } });
  }
  return n;
}
export async function fillProfiles({ apply = false, log = () => {} } = {}) {
  const have = new Set((await User.collection.distinct('_id')).map(String)), seen = new Set();
  for (const o of await OnlinePayment.collection.find({ status: 'paid', userId: { $ne: null } }).sort({ completedAt: -1 }).toArray()) {
    if (!have.has(String(o.userId)) || !(await profileGaps(o))) continue;
    seen.add(String(o.userId));
    if (apply) await fillProfile(o);
  }
  if (seen.size) log(`profile  ${seen.size} learner(s): empty boxes filled from the address of their payment`);
  return seen.size;
}

export async function fixIndexes({ apply = false, log = () => {} } = {}) {
  let n = 0;
  for (const M of ALL_MODELS) {
    const name = M.collection.collectionName, { toDrop, toCreate } = await M.diffIndexes({ indexOptionsToCreate: true });
    if (!toDrop.length && !toCreate.length) continue;
    // a unique index cannot be built over values that repeat: leave this collection as it is
    let repeats = false;
    for (const [key, o = {}] of toCreate) {
      if (!o.unique || o.partialFilterExpression || o.sparse) continue;
      const _id = Object.fromEntries(Object.keys(key).map((k) => [k.replace(/\./g, '_'), '$' + k]));
      if ((await M.collection.aggregate([{ $group: { _id, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $limit: 1 }]).toArray()).length) repeats = true;
    }
    if (repeats) { log(`indexes  ${name}: left as they are, some records repeat`); continue; }
    n += toDrop.length + toCreate.length;
    log(`indexes  ${name}: ${[...toDrop.map((x) => '− ' + x), ...toCreate.map(([k, o]) => '+ ' + Object.keys(k).join(', ') + (o && o.unique ? ' (unique)' : ''))].join('; ')}`);
    if (apply) { for (const x of toDrop) await M.collection.dropIndex(x); await M.createIndexes(); }
  }
  return n;
}

export async function tidyDb(db, { apply = false, remove = false, log = () => {} } = {}) {
  const o = { apply, log };
  const split = (await splitRecords(db, o)).changed;
  const renamed = await renameCourseFields(o);
  const removed = await removeLeftovers({ ...o, remove });
  const flat = await flattenRecords(o), invoices = await fixPackageInvoices(o), profiles = await fillProfiles(o);
  const indexes = await fixIndexes(o);
  let dropped = 0;
  for (const { name } of await db.listCollections().toArray()) {
    if (!NOT_USED.includes(name) || await db.collection(name).countDocuments()) continue;
    dropped++; log(`drop     ${name} (empty, not used)`);
    if (apply) await db.collection(name).drop();
  }
  const modules = new Set((await CourseModule.collection.distinct('_id')).map(String));
  const enrollments = await LearnerEnrollment.collection.distinct('_id');
  const dead = async () => (await LearnerModuleProgress.collection.find({ moduleId: { $ne: null }, enrollmentId: { $in: enrollments } }, { projection: { moduleId: 1 } }).toArray()).filter((p) => !modules.has(String(p.moduleId))).length;
  const links = await dead();
  if (links) log(`links    ${links} module progress record(s) point to an old copy of their module`);
  if (apply) await relinkAll();
  return { split, renamed, removed, flat, invoices, profiles, indexes, dropped, links, changed: split + renamed + (remove ? removed : 0) + flat + invoices + profiles + indexes + dropped + links };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDotEnv, readConfig } = await import('../src/config/env.js');
  const { connect } = await import('../src/config/database.js');
  loadDotEnv();
  const config = readConfig(), apply = process.argv.includes('--apply'), remove = process.argv.includes('--remove-leftovers');
  const { client, db } = await connect(config.mongoUri, config.dbName);
  console.log(`Database: ${config.dbName}\n`);
  try {
    const r = await tidyDb(db, { apply, remove, log: (m) => console.log('  ' + m) });
    console.log(!r.changed ? '  Everything is in order.' : apply ? '\nDone.' : '\nNothing changed. To do it: npm run tidy:db -- --apply');
  } finally { await client.close(); }
}
