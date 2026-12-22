// Puts an existing database in order, in one go:
//   1. the old mixed "registrationsAndStudents" records → studentRecords, courseBatches, collegeRegistrations (split-records.js)
//   2. old short field names → the full names (rename-fields.js)
//   3. leftovers of accounts that no longer exist (sign-ins, profiles, progress, results …) are removed.
//      Payments and payment errors are the business's accounts: they always stay.
//   4. indexes as the models declare them; empty collections nothing uses any more are dropped
//   5. links of module progress, quiz results and certificates worked out again
//   npm run tidy:db               shows what would change, changes nothing
//   npm run tidy:db -- --apply    does it. Safe to run again.
import { pathToFileURL } from 'node:url';
import {
  ALL_MODELS, User, LoginSession, EmailLink, LearnerProfile, LearnerProgress, LearnerQuestion, LearnerQuizResult, LearnerResume, LearnerJobApplication,
  LearnerCertificate, LearnerEnrollment, LearnerModuleProgress, LearnerSubscription, CourseModule,
  SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt,
} from '../src/models/index.js';
import { relinkAll } from '../src/models/learner-enrollments.js';
import { bucket } from '../src/config/database.js';
import { splitRecords } from './split-records.js';
import { renameCourseFields } from './rename-fields.js';

const OWNED = [LoginSession, EmailLink, LearnerProfile, LearnerProgress, LearnerQuestion, LearnerQuizResult, LearnerResume, LearnerJobApplication, LearnerCertificate,
  LearnerEnrollment, LearnerModuleProgress, LearnerSubscription, SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt];
const NOT_USED = ['upiQrPayments', 'courseMediaFiles'];

export async function removeLeftovers({ apply = false, log = () => {} } = {}) {
  const have = new Set((await User.collection.distinct('_id')).map(String));
  if (!have.size) { log('no accounts at all: nothing removed (is this the right database?)'); return 0; }
  let n = 0;
  for (const M of OWNED) {
    const gone = (await M.collection.distinct('userId')).filter((id) => id != null && !have.has(String(id)));
    if (!gone.length) continue;
    const count = await M.collection.countDocuments({ userId: { $in: gone } });
    n += count; log(`remove   ${count} from ${M.collection.collectionName} (${gone.length} deleted account${gone.length > 1 ? 's' : ''})`);
    if (apply) await M.collection.deleteMany({ userId: { $in: gone } });
  }
  // resume files are "<userId>/resume.<ext>"
  const files = (await bucket('resumes').find({}).toArray()).filter((f) => /^[0-9a-f]{24}\//.test(f.filename) && !have.has(f.filename.slice(0, 24)));
  if (files.length) { n += files.length; log(`remove   ${files.length} resume file(s) of deleted accounts`); }
  if (apply) for (const f of files) await bucket('resumes').delete(f._id);
  return n;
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

export async function tidyDb(db, { apply = false, log = () => {} } = {}) {
  const o = { apply, log };
  const split = (await splitRecords(db, o)).changed;
  const renamed = await renameCourseFields(o);
  const removed = await removeLeftovers(o);
  const indexes = await fixIndexes(o);
  let dropped = 0;
  for (const { name } of await db.listCollections().toArray()) {
    if (!NOT_USED.includes(name) || await db.collection(name).countDocuments()) continue;
    dropped++; log(`drop     ${name} (empty, not used)`);
    if (apply) await db.collection(name).drop();
  }
  const modules = new Set((await CourseModule.collection.distinct('_id')).map(String));
  const dead = async () => (await LearnerModuleProgress.collection.find({ moduleId: { $ne: null } }, { projection: { moduleId: 1 } }).toArray()).filter((p) => !modules.has(String(p.moduleId))).length;
  const links = await dead();
  if (links) log(`links    ${links} module progress record(s) point to an old copy of their module`);
  if (apply) await relinkAll();
  return { split, renamed, removed, indexes, dropped, links, changed: split + renamed + removed + indexes + dropped + links };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDotEnv, readConfig } = await import('../src/config/env.js');
  const { connect } = await import('../src/config/database.js');
  loadDotEnv();
  const config = readConfig(), apply = process.argv.includes('--apply');
  const { client, db } = await connect(config.mongoUri, config.dbName);
  console.log(`Database: ${config.dbName}\n`);
  try {
    const r = await tidyDb(db, { apply, log: (m) => console.log('  ' + m) });
    console.log(!r.changed ? '  Everything is in order.' : apply ? '\nDone.' : '\nNothing changed. To do it: npm run tidy:db -- --apply');
  } finally { await client.close(); }
}
