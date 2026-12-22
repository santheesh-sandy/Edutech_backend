// One-time setup of a new MongoDB database (Atlas or your own server), using the settings in backend/.env:
//   npm run setup                                              check settings, connect, create indexes, load courses + programs
//   npm run setup -- --admin you@ingageedutech.com             also make that account an admin (sign up on the site first,
//                                                              or set ADMIN_PASSWORD to create the account here)
// Safe to run again: it only adds what is missing and prints what is in the database.
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { createAuthService } from '../src/services/auth.service.js';
import { createMailer } from '../src/services/mail.service.js';
import { ALL_MODELS, User, StaffMember, LearnerProgress } from '../src/models/index.js';
import { moveProgressParts } from '../src/models/learner-progress-parts.js';
import { moveEnrollments, relinkAll } from '../src/models/learner-enrollments.js';
import { loadBuiltInQuizzes } from '../src/models/built-in-quiz-question.model.js';
import { seedCourses } from './seed-courses.js';
import { seedWebsite } from './seed-website.js';
import { renameCollections } from './rename-collections.js';
import { renameFields } from './rename-fields.js';
import { splitRecords } from './split-records.js';

loadDotEnv();
const args = process.argv.slice(2);
const adminEmail = (() => { const i = args.indexOf('--admin'); return i >= 0 ? String(args[i + 1] || '').trim().toLowerCase() : ''; })();
const config = readConfig();
const ok = (m) => console.log('  ✔ ' + m), bad = (m) => console.log('  ✖ ' + m), info = (m) => console.log('    ' + m);

console.log('\n1. Settings (backend/.env)');
const uri = process.env.MONGODB_URI || '';
if (!uri || /<|>|PASSWORD|xxxxx/i.test(uri)) { bad('MONGODB_URI is empty or still the example. Paste your Atlas connection string into backend/.env'); process.exit(1); }
ok('MONGODB_URI is set → ' + uri.replace(/\/\/[^@]*@/, '//<user>:<password>@'));
ok('Database name: ' + config.dbName);
for (const [k, v, need] of [['JWT_SECRET', process.env.JWT_SECRET, 'required'], ['PUBLIC_API_URL', process.env.PUBLIC_API_URL, 'required'], ['ALLOWED_ORIGINS', process.env.ALLOWED_ORIGINS, 'required'], ['SITE_URL', process.env.SITE_URL, 'required'],
  ['CCAVENUE_WORKING_KEY', config.ccavenue.workingKey, 'online payments'], ['AWS_ACCESS_KEY_ID', config.aws.accessKeyId, 'private S3 videos'], ['SMTP_URL', config.smtpUrl, 'emails'], ['FORM_NOTIFY_EMAIL', config.formNotifyTo, 'form alerts']])
  (v ? ok : bad)(`${k} ${v ? 'is set' : 'is empty'} (${need})`);

console.log('\n2. Connecting to MongoDB');
let client, db;
try {
  ({ client, db } = await connect(uri, config.dbName));
  ok('Connected. Indexes created for ' + ALL_MODELS.length + ' collections.');
} catch (e) {
  const m = String(e && e.message || e);
  bad('Could not connect: ' + m.replace(/\/\/[^@]*@/g, '//***@').slice(0, 200));
  if (/whitelist|IP|Could not connect to any servers/i.test(m)) info('→ Atlas → Security → Network Access → Add IP Address: add this computer (and the server). Wait 1–2 minutes, run again.');
  else if (/auth|bad auth|Authentication failed/i.test(m)) info('→ Wrong database user or password. Atlas → Security → Database Access: check the user, reset its password, update MONGODB_URI. A password with @ : / ? # must be URL-encoded (e.g. @ → %40).');
  else if (/querySrv|ENOTFOUND|ECONNREFUSED/i.test(m)) info('→ DNS lookup failed. Check the cluster address in MONGODB_URI, or set DNS_SERVERS=1.1.1.1,8.8.8.8 in backend/.env.');
  process.exit(1);
}

try {
  const renamed = await renameCollections(db);
  if (renamed.length) {
    ok('Collections renamed: ' + renamed.join(', '));
    for (const m of ALL_MODELS) await m.createIndexes();
  }

  console.log('\n3. Loading the project data');
  const r = await seedCourses({ quiet: true });
  ok(`Courses: ${r.added} added, ${r.total - r.added} already there (backend/data/courses.json, ${r.total} courses)`);
  const w = await seedWebsite({ quiet: true });
  ok(`Website content: ${w.added} added, ${w.total - w.added} already there (backend/data/website)`);

  const old = await renameFields();
  const changed = Object.entries(old).filter(([, n]) => n);
  if (changed.length) ok('Old field names changed to the current ones: ' + changed.map(([k, n]) => `${k} ${n}`).join(', '));
  // enrolments first: module progress, quiz results and certificates link to them
  const enrolled = await moveEnrollments();
  if (enrolled) ok(`Enrolments of ${enrolled} learner(s) moved to learnerEnrollments`);
  const moved = await moveProgressParts(LearnerProgress);
  if (moved) ok(`Quiz results, resumes, job applications and certificates of ${moved} learner(s) moved to their own collections`);
  const builtIn = await loadBuiltInQuizzes();
  if (builtIn) ok(`${builtIn} test questions of course 1 (written in the portal) saved to builtInQuizQuestions`);
  const linked = await relinkAll();
  if (linked) ok(`Module progress, quiz questions and certificate dates worked out for ${linked} learner(s)`);

  const split = await splitRecords(db, { apply: true, log: info });
  if (split.changed) ok('Old registrationsAndStudents records moved to studentRecords, courseBatches and collegeRegistrations (the old collection is kept)');

  if (adminEmail) {
    console.log('\n4. Admin account');
    let u = await User.findOne({ email: adminEmail }).lean();
    if (!u && process.env.ADMIN_PASSWORD) {
      const auth = createAuthService({ config, mailer: createMailer(config, () => {}) });
      try {
        await auth.signup({ email: adminEmail, password: process.env.ADMIN_PASSWORD, details: { fullName: 'Admin' } }, 'setup', { anyPassword: true });
        u = await User.findOne({ email: adminEmail }).lean();
        ok('Account created for ' + adminEmail);
      } catch (e) {
        bad('ADMIN_PASSWORD was not accepted: ' + e.message);
      }
    }
    if (!u) bad(`No account for ${adminEmail}. Sign up on the site with it (or set ADMIN_PASSWORD), then run this again.`);
    else { await StaffMember.updateOne({ userId: u._id }, { $set: { role: 'admin' }, $setOnInsert: { createdAt: new Date() } }, { upsert: true }); ok(adminEmail + ' is an admin.'); }
  }

  console.log('\nWhat is in the database now:');
  for (const m of ALL_MODELS) info(`${m.collection.collectionName.padEnd(18)} ${await m.estimatedDocumentCount()}`);
  console.log('\nDone. Start the backend with: npm start   (check http://localhost:' + config.port + '/health)\n');
} finally { await client.close(); }
