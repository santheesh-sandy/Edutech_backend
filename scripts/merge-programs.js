// The Google programs used to be stored twice: in "courses" (website page) and in "registrationsAndStudents" (recordType "course",
// price charged by the fee form). Now only "courses" is used. This script removes the old copies.
//   npm run merge:programs              shows what would be removed, changes nothing
//   npm run merge:programs -- --apply   saves the old records to a file in backups/, then removes the safe ones
//   add --local to use the MongoDB on this computer instead of the one in .env
// An old record is removed only when "courses" has the same program, shown or hidden alike, at the same price. Any other
// one is listed and kept: correct the program in Admin → Courses first.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Course, CareerHubRecord } from '../src/models/index.js';

const norm = (v) => String(v || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/\bprogram\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

export async function mergePrograms({ apply = false, backupDir = 'backups', log = console.log } = {}) {
  const old = await CareerHubRecord.find({ recordType: 'course' }).lean();
  const programs = await Course.find({ courseType: 'google', isDeleted: { $ne: true } }).lean();
  const safe = [], kept = [];
  for (const r of old) {
    const d = r.details || {}, c = programs.find((p) => (d.slug && p.slug === d.slug) || norm(p.programTitle || p.title) === norm(d.title));
    const active = r.status === 'active' && !r.isDeleted;
    const why = !c ? 'not in courses'
      : active && +d.price !== +c.fee ? `price ₹${d.price} here, ₹${c.fee} in courses`
        : active && c.isHidden ? 'active here, hidden in courses'
          : !active && !c.isHidden ? 'inactive here, shown in courses' : '';
    (why ? kept : safe).push({ r, c, why });
    log(`${why ? 'KEEP  ' : 'REMOVE'} ${d.title || r.recordId}${why ? ' (' + why + ')' : ' → courses ' + c.courseNumber}`);
  }
  let file = null, removed = 0;
  if (apply && safe.length) {
    mkdirSync(backupDir, { recursive: true });
    file = `${backupDir}/program-records-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, JSON.stringify(safe.map((x) => x.r), null, 2));
    if (JSON.parse(readFileSync(file, 'utf8')).length !== safe.length) throw new Error('The backup could not be read back. Nothing was removed.');
    for (const { r, c } of safe) {
      if (r.details.code && !c.programCode) await Course.updateOne({ _id: c._id }, { $set: { programCode: r.details.code } });
    }
    removed = (await CareerHubRecord.deleteMany({ _id: { $in: safe.map((x) => x.r._id) }, recordType: 'course' })).deletedCount;
  }
  log(apply ? `Removed ${removed}, kept ${kept.length}.${file ? ' Backup: ' + file : ''}` : `${safe.length} can be removed, ${kept.length} kept. Nothing changed. To remove: npm run merge:programs -- --apply`);
  return { safe: safe.length, kept: kept.length, removed, file };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDotEnv, readConfig } = await import('../src/config/env.js');
  const { connect } = await import('../src/config/database.js');
  if (process.argv.includes('--local')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017';
  loadDotEnv();
  const config = readConfig();
  const { client } = await connect(config.mongoUri, config.dbName);
  console.log(`Database: ${config.mongoUri.replace(/\/\/[^@/]*@/, '//***@')} / ${config.dbName}\n`);
  try { await mergePrograms({ apply: process.argv.includes('--apply') }); } finally { await client.close(); }
}
