// The data API (/rest/v1/<table>): its columns and the MongoDB fields they are kept in.
// One naming rule for every API answer and request: full camelCase names, the same as in MongoDB. Only one thing differs
// from the stored document:
//   site_courses.content  is the course itself (title, fee, curriculum …), stored as top-level fields of the document
// Anything not listed here is not a column: it is refused in a request and never sent in an answer.
//   column → { path: field in MongoDB, type: objectId | date | number }
// Access rules: ../policies/table-access.policy.js
import { LearnerProfile } from './learner-profile.model.js';
import { LearnerProgress } from './learner-progress.model.js';
import { StaffMember } from './staff-member.model.js';
import { LearnerQuestion } from './learner-question.model.js';
import { Course, COURSE_RECORD_FIELDS } from './course.model.js';
import { StudentRecord } from './student-record.model.js';
import { CollegeRegistration } from './college-registration.model.js';
import { CourseBatch } from './course-batch.model.js';
import { ApiError } from '../utils/api-error.js';
import { toObjectId, isObjectIdText } from '../utils/ids.js';

// 'userId:objectId email …' → { userId: { path: 'userId', type: 'objectId' }, email: { path: 'email' }, … }
const columns = (text) => Object.fromEntries(text.trim().split(/\s+/).map((c) => {
  const [name, type] = c.split(':');
  return [name, type ? { path: name, type } : { path: name }];
}));

export const TABLES = {
  profiles: {
    model: LearnerProfile, pk: 'userId',
    columns: columns(`userId:objectId email fullName phone college address city state pinCode profilePhoto currentSituation careerGoal hoursPerWeek:number
      education resumeFilePath resumeFileName resumeDetails updatedAt:date`),
  },
  learner_state: {
    model: LearnerProgress, pk: 'userId',
    columns: columns('userId:objectId enrollments lmsData updatedAt:date'),
  },
  staff: {
    model: StaffMember, pk: 'userId',
    columns: columns('userId:objectId role createdAt:date'),
  },
  doubts: {
    model: LearnerQuestion, pk: 'questionNumber',
    columns: columns('questionNumber:number userId:objectId courseName question askedFrom askedAt:date answerText answeredBy:objectId answeredAt:date'),
  },
  site_courses: {
    model: Course, pk: 'courseNumber',
    columns: { ...columns('courseNumber:number isDeleted isBuiltIn updatedAt:date updatedBy:objectId'), content: { path: '*', spread: true } },
  },
  student_records: {
    model: StudentRecord, pk: 'studentCode',
    columns: columns('studentCode fullName email phone college city origin courses coursePayments batchName status loginMethod notes createdAt:date updatedAt:date updatedBy:objectId'),
  },
  college_registrations: {
    model: CollegeRegistration, pk: 'registrationNumber',
    columns: columns(`registrationNumber collegeName collegeEmail contactPersonName mobileNumber institutionType studentCount trainingInterest
      status location designation departments studyYear webinarDate notes createdAt:date updatedAt:date updatedBy:objectId`),
  },
  course_batches: {
    model: CourseBatch, pk: 'batchCode',
    columns: columns('batchCode batchName courseTitle trainerName startsOn timeZone capacity:number status notes createdAt:date updatedAt:date updatedBy:objectId'),
  },
};

// the MongoDB field of a column (an unknown name is refused)
export function columnOf(table, col) {
  const c = Object.hasOwn(TABLES[table].columns, String(col)) ? TABLES[table].columns[col] : null;
  if (!c) throw new ApiError(400, `Unknown column ${String(col).slice(0, 60)}`, '42703');
  return c;
}
// a value from the website → the value stored in MongoDB
export function dbValue(table, col, v) {
  const c = columnOf(table, col);
  if (v == null) return v;
  if (c.type === 'objectId') return Array.isArray(v) ? v.map((x) => toObjectId(x) || x) : toObjectId(v) || v;
  if (c.type === 'date') return typeof v === 'string' && v ? new Date(v) : v;
  if (c.type === 'number') return Array.isArray(v) ? v.map((x) => (x === '' || isNaN(+x) ? x : +x)) : v === '' || isNaN(+v) ? v : +v;
  return v;
}
// an API row → the MongoDB fields to save
export function toDoc(table, row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    const c = columnOf(table, k), val = dbValue(table, k, v);
    if (c.spread) Object.assign(out, val && typeof val === 'object' ? courseFields(val) : {}); // course content: one field per key
    else out[c.path] = val;
  }
  return out;
}
// course content only: never the fields of the record itself (courseNumber, isDeleted …)
const courseFields = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !COURSE_RECORD_FIELDS.includes(k)));
const outValue = (v) => (v instanceof Date ? v.toISOString() : v != null && typeof v === 'object' && v._bsontype === 'ObjectId' ? String(v) : v);

// the column names asked for ('*' or none = all)
export function columnList(table, text) {
  if (!text || text === '*') return Object.keys(TABLES[table].columns);
  const list = String(text).split(',').map((s) => s.trim()).filter(Boolean);
  list.forEach((c) => columnOf(table, c));
  return list;
}
// a MongoDB document → an API row (only the asked-for columns when given)
export function toRow(table, doc, asked) {
  const r = {}, all = !asked || asked === '*';
  for (const col of columnList(table, asked)) {
    const c = columnOf(table, col);
    if (c.spread) { r[col] = JSON.parse(JSON.stringify(courseFields(doc))); continue; }
    const v = doc[c.path];
    if (v !== undefined) r[col] = outValue(v); else if (!all) r[col] = null;
  }
  return r;
}
// filter for one row by its key
export function pkFilter(table, key) {
  const { pk } = TABLES[table];
  return { [columnOf(table, pk).path]: dbValue(table, pk, key) };
}
export const validKey = (table, key) => (TABLES[table].columns[TABLES[table].pk].type === 'objectId' ? isObjectIdText(String(key)) : key != null);
// an access rule's filter ({ userId: x }) → the same filter with MongoDB values
export function dbFilter(table, f) {
  return Object.fromEntries(Object.entries(f).map(([k, v]) => (Object.hasOwn(TABLES[table].columns, k) ? [columnOf(table, k).path, dbValue(table, k, v)] : [k, v])));
}
