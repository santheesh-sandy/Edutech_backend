// "registrationsAndStudents" kept five kinds of record in one collection, with their fields inside "details". Each kind now
// has its own collection with its own fields:
//   student  → studentRecords          college → collegeRegistrations (the staff fields of the registration)
//   batch    → courseBatches           registration (old Fee Payment entries) → the student's record, when it was verified
//   user     → nothing: Admin → Users lists the real sign-in accounts. A student row without an account → studentRecords
//   npm run split:records              shows what would be copied, changes nothing
//   npm run split:records -- --apply   copies it (npm run setup does this too)
// Safe to run again: what is there already is not copied twice. The old collection is never changed: it stays as a backup.
import { pathToFileURL } from 'node:url';
import { User, StudentRecord, CourseBatch, CollegeRegistration, nextNumber, nextStudentCode, useStudentCode } from '../src/models/index.js';
import { BATCH_STATUSES } from '../src/models/course-batch.model.js';
import { COLLEGE_STATUSES } from '../src/models/college-registration.model.js';

const text = (v) => (v == null ? '' : String(v).trim());
const lc = (v) => text(v).toLowerCase();
const uniq = (list) => [...new Set(list.map(text).filter(Boolean))];
// leaves out the empty ones
const filled = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && !Number.isNaN(v)));

// the next free number (rows written by hand may have used some already)
async function freeNumber(counter, format, taken) {
  for (;;) { const v = format(String(await nextNumber(counter)).padStart(5, '0')); if (!(await taken(v))) return v; }
}

export async function splitRecords(db, { apply = false, log = () => {} } = {}) {
  const rows = await db.collection('registrationsAndStudents').find({ isDeleted: { $ne: true } }).sort({ createdAt: 1 }).toArray();
  const of = (k) => rows.filter((r) => r.recordType === k);
  const n = { students: 0, batches: 0, colleges: 0, skipped: 0 };

  // students: one record per email, with every course of its old rows
  const people = new Map();
  const add = (r, courses, fees) => {
    const d = r.details || {}, email = lc(d.email || r.email);
    if (!email) { n.skipped++; return; }
    const p = people.get(email) || { email, courses: [], coursePayments: [], createdAt: r.createdAt || new Date() };
    p.studentCode = p.studentCode || text(d.code);
    for (const [to, from] of [['fullName', d.name], ['phone', d.phone], ['college', d.college], ['city', d.city], ['origin', d.origin], ['batchName', d.batch], ['loginMethod', d.loginMethod]]) p[to] = p[to] || text(from);
    if (d.passwordAt && !Number.isNaN(Date.parse(d.passwordAt))) p.passwordSetAt = new Date(d.passwordAt);
    if (r.recordType === 'student') p.status = r.status === 'inactive' ? 'inactive' : 'active';
    p.courses = uniq([...p.courses, ...courses]);
    for (const [courseTitle, amount] of Object.entries(fees)) if (!p.coursePayments.some((x) => x.courseTitle === courseTitle)) p.coursePayments.push({ courseTitle, amount: +amount || 0 });
    people.set(email, p);
  };
  for (const r of of('student')) add(r, [].concat((r.details || {}).courses || [], (r.details || {}).course || []), (r.details || {}).feesByCourse || {});
  for (const r of of('registration')) {
    const d = r.details || {};
    if (['verified', 'invited', 'password'].includes(r.status)) add(r, [d.course], d.course && d.amount != null && d.amount !== '' ? { [d.course]: d.amount } : {});
    else { n.skipped++; log(`not copied: registration of ${lc(d.email || r.email) || '(no email)'} is "${r.status}"`); }
  }
  for (const r of of('user')) {
    const d = r.details || {}, email = lc(d.email || r.email);
    if (text(d.role) === 'student' && email && !people.has(email) && !(await User.exists({ email }))) add(r, [], {});
  }
  for (const p of people.values()) {
    if (await StudentRecord.exists({ email: p.email })) continue;
    n.students++; log(`student  ${p.email}${p.courses.length ? ': ' + p.courses.join(', ') : ''}`);
    if (!apply) continue;
    if (p.studentCode) await useStudentCode(p.studentCode);
    if (!p.studentCode || (await StudentRecord.exists({ studentCode: p.studentCode }))) p.studentCode = await nextStudentCode();
    await StudentRecord.create({ ...filled(p), status: p.status || 'active', updatedAt: new Date() });
  }

  for (const r of of('batch')) {
    const d = r.details || {};
    if (await CourseBatch.exists(d.code ? { batchCode: text(d.code) } : { batchName: text(d.batch), courseTitle: text(d.course), startsOn: text(d.startsOn).slice(0, 10) || null })) continue;
    n.batches++; log(`batch    ${text(d.batch)} (${text(d.course)})`);
    if (!apply) continue;
    await CourseBatch.create({ ...filled({ batchName: text(d.batch), courseTitle: text(d.course), trainerName: text(d.trainer), startsOn: text(d.startsOn).slice(0, 10), timeZone: text(d.timeZone), capacity: d.capacity === '' || d.capacity == null ? null : +d.capacity }),
      batchCode: text(d.code) || (await freeNumber('courseBatch', (x) => 'BAT-' + x, (v) => CourseBatch.exists({ batchCode: v }))), status: BATCH_STATUSES.includes(r.status) ? r.status : 'open', createdAt: r.createdAt || new Date(), updatedAt: new Date() });
  }

  for (const r of of('college')) {
    const d = r.details || {}, status = r.status === 'pending' ? 'new' : COLLEGE_STATUSES.includes(r.status) ? r.status : 'new';
    const staffFields = filled({ location: text(d.location), designation: text(d.designation), departments: text(d.departments), studyYear: text(d.year), webinarDate: text(d.webinar).slice(0, 10) });
    const had = await CollegeRegistration.findOne(d.registrationNumber ? { registrationNumber: text(d.registrationNumber) } : { collegeName: text(d.college), collegeEmail: lc(d.email) }).lean();
    // from the form: only what staff added to it; a value already on the registration stays
    const set = had ? Object.fromEntries(Object.entries(staffFields).filter(([k]) => !had[k])) : {};
    if (had && status !== 'new' && (!had.status || had.status === 'new')) set.status = status;
    if (had && !Object.keys(set).length) continue;
    n.colleges++; log(`college  ${text(d.college)}`);
    if (!apply) continue;
    if (had) { await CollegeRegistration.updateOne({ _id: had._id }, { $set: { ...set, updatedAt: new Date() } }); continue; }
    const createdAt = r.createdAt || new Date();
    await CollegeRegistration.collection.insertOne({ ...filled({ collegeName: text(d.college), collegeEmail: lc(d.email), contactPersonName: text(d.rep || d.representative), mobileNumber: text(d.phone), institutionType: text(d.institutionType), studentCount: text(d.students), trainingInterest: text(d.interest) }),
      ...staffFields, registrationNumber: text(d.registrationNumber) || (await freeNumber('collegeRegistration', (x) => `CR-${createdAt.getFullYear()}-${x}`, (v) => CollegeRegistration.exists({ registrationNumber: v }))), status, createdAt, updatedAt: new Date() });
  }
  return { ...n, changed: n.students + n.batches + n.colleges };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDotEnv, readConfig } = await import('../src/config/env.js');
  const { connect } = await import('../src/config/database.js');
  loadDotEnv();
  const config = readConfig(), apply = process.argv.includes('--apply');
  const { client, db } = await connect(config.mongoUri, config.dbName);
  console.log(`Database: ${config.dbName}\n`);
  try {
    const r = await splitRecords(db, { apply, log: (m) => console.log('  ' + m) });
    console.log(`\n${apply ? 'Copied' : 'Would copy'}: ${r.students} student(s), ${r.batches} batch(es), ${r.colleges} college(s). Not copied: ${r.skipped}.${apply ? '' : '\nNothing changed. To copy: npm run split:records -- --apply'}`);
  } finally { await client.close(); }
}
