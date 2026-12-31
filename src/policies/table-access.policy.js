// Access rules per collection for the data API (/rest/v1/<table>): who may read, add, change and delete what.
//   read(ctx)          → a filter (column names) added to every read / update / delete (null = no rows)
//   insert(ctx, row)   → fill defaults and check a new row (throw to refuse)
//   update(ctx)        → the columns that may be changed (null = not allowed)
//   stamp(ctx, set)    → what the server fills in on a change (who and when)
//   touch              → updatedAt = now on every change
//   remove(ctx)        → true when deleting is allowed (rows are still limited by read())
// ctx: { uid, email, role: 'anon' | 'authenticated', isStaff() } (isStaff: admin or mentor, not coordinator or industry)
// Column names: models/tables.js.
import { PORTAL_COURSE } from '../models/course.model.js';
import { STUDENT_STATUSES, nextStudentCode, useStudentCode } from '../models/student-record.model.js';
import { COLLEGE_STATUSES } from '../models/college-registration.model.js';
import { BATCH_STATUSES } from '../models/course-batch.model.js';
import { nextNumber } from '../models/index.js';
import { okEmail } from '../utils/helpers.js';
import { ApiError } from '../utils/api-error.js';

const NONE = null;
const STUDENT_COLS = ['fullName', 'email', 'phone', 'college', 'city', 'origin', 'courses', 'coursePayments', 'batchName', 'status', 'notes'];
const COLLEGE_COLS = ['collegeName', 'collegeEmail', 'contactPersonName', 'mobileNumber', 'institutionType', 'studentCount', 'trainingInterest', 'status', 'location', 'designation', 'departments', 'studyYear', 'webinarDate', 'notes'];
const BATCH_COLS = ['batchName', 'courseTitle', 'trainerName', 'startsOn', 'timeZone', 'capacity', 'status', 'notes'];
const own = (key) => (ctx) => (ctx.uid ? { [key]: ctx.uid } : NONE);
const deny = (m = 'Not allowed') => { throw new ApiError(403, m, '42501'); };
const str = (v, max, name, { required = false } = {}) => {
  if (v === undefined || v === null || v === '') { if (required) throw new ApiError(400, `${name} is required`, '23502'); return v ?? null; }
  if (typeof v !== 'string' || v.length > max) throw new ApiError(400, `${name} is too long`, '23514');
  return v;
};
const size = (v, max, name) => { if (JSON.stringify(v ?? null).length > max) throw new ApiError(400, `${name} is too large`, '23514'); return v; };
const now = () => new Date();

async function staffOrOwn(ctx, key) {
  if (await ctx.isStaff()) return {};
  return ctx.uid ? { [key]: ctx.uid } : NONE;
}
async function staffOnly(ctx) { return (await ctx.isStaff()) ? {} : NONE; }

// lists that staff keep (students, colleges, batches): staff add, change and delete; the server stamps who and when
function staffList({ cols, defaults, check, derive, newKey, read = staffOnly }) {
  return {
    read,
    insert: async (ctx, r) => {
      if (!(await ctx.isStaff())) deny();
      const row = clean(r, { ...defaults, createdAt: now(), updatedAt: now(), updatedBy: ctx.uid }, [...cols, 'createdAt'], (x) => check(x, true));
      Object.assign(row, await newKey(r));
      return row;
    },
    update: async (ctx) => ((await ctx.isStaff()) ? cols : NONE),
    stamp: (ctx, set) => { set.updatedBy = ctx.uid; },
    writeFilter: staffOnly,
    check: (r) => check(r, false),
    derive,
    touch: true,
    remove: (ctx) => ctx.isStaff(),
  };
}
const lowerEmail = (k) => (row) => { if (row[k] !== undefined) row[k] = String(row[k] || '').trim().toLowerCase() || undefined; };
// a key typed by staff (imported codes too), else the next number
const keyOr = (k, next) => async (r) => ({ [k]: str(r[k], 40, k) || (await next()) });

export const POLICIES = {
  staff: {
    read: (ctx) => staffOrOwn(ctx, 'userId'),
    insert: () => deny('Staff are added by the site owner (Admin → Users).'),
    update: () => NONE,
    remove: () => false,
  },

  profiles: {
    read: (ctx) => staffOrOwn(ctx, 'userId'),
    insert: (ctx, r) => {
      if (!ctx.uid || (r.userId ?? ctx.uid) !== ctx.uid) deny();
      return clean(r, { userId: ctx.uid, email: ctx.email, updatedAt: now() }, ['fullName', 'phone', 'college', 'address', 'city', 'state', 'pinCode', 'profilePhoto', 'currentSituation', 'careerGoal', 'hoursPerWeek', 'education', 'resumeFilePath', 'resumeFileName', 'resumeDetails'], profileCheck);
    },
    update: (ctx) => (ctx.uid ? ['fullName', 'phone', 'college', 'address', 'city', 'state', 'pinCode', 'profilePhoto', 'currentSituation', 'careerGoal', 'hoursPerWeek', 'education', 'resumeFilePath', 'resumeFileName', 'resumeDetails'] : NONE),
    touch: true,
    writeFilter: own('userId'),
    check: profileCheck,
    remove: () => false,
  },

  learner_state: {
    read: (ctx) => staffOrOwn(ctx, 'userId'),
    insert: (ctx, r) => {
      if (!ctx.uid || (r.userId ?? ctx.uid) !== ctx.uid) deny();
      return clean(r, { userId: ctx.uid, enrollments: [], lmsData: {}, updatedAt: now() }, ['enrollments', 'lmsData'], stateCheck);
    },
    update: (ctx) => (ctx.uid ? ['enrollments', 'lmsData'] : NONE),
    touch: true,
    writeFilter: own('userId'),
    check: stateCheck,
    remove: () => false,
  },

  doubts: {
    read: (ctx) => staffOrOwn(ctx, 'userId'),
    insert: (ctx, r) => {
      if (!ctx.uid || (r.userId ?? ctx.uid) !== ctx.uid || r.answerText || r.answeredBy) deny();
      const row = clean(r, { userId: ctx.uid, askedFrom: 'chat', askedAt: now() }, ['courseName', 'question', 'askedFrom'], null);
      str(row.question, 2000, 'question', { required: true }); str(row.courseName, 120, 'courseName');
      if (!['chat', 'lms'].includes(row.askedFrom)) throw new ApiError(400, 'askedFrom must be chat or lms', '23514');
      return row;
    },
    update: async (ctx) => ((await ctx.isStaff()) ? ['answerText'] : NONE),
    stamp: (ctx, set) => { if (set.answerText !== undefined) Object.assign(set, { answeredAt: now(), answeredBy: ctx.uid }); },
    writeFilter: staffOnly,
    check: (r) => { str(r.answerText, 4000, 'answerText'); },
    remove: (ctx) => ctx.isStaff(),
  },

  site_courses: {
    read: () => ({ courseType: PORTAL_COURSE.courseType }), // everyone; the portal's own courses only
    insert: async (ctx, r) => {
      if (!(await ctx.isStaff())) deny();
      if (!Number.isInteger(+r.courseNumber) || +r.courseNumber <= 0) throw new ApiError(400, 'courseNumber must be a positive whole number', '23514');
      return clean(r, { courseNumber: +r.courseNumber, content: {}, isDeleted: false, updatedAt: now(), updatedBy: ctx.uid }, ['content', 'isDeleted'], (x) => size(x.content, 2e6, 'course'));
    },
    update: async (ctx) => ((await ctx.isStaff()) ? ['content', 'isDeleted'] : NONE),
    stamp: (ctx, set) => { set.updatedBy = ctx.uid; },
    touch: true,
    writeFilter: staffOnly,
    remove: (ctx) => ctx.isStaff(),
  },

  // Admin → Learners; a student reads their own record (the courses staff or a payment gave them)
  student_records: staffList({
    read: async (ctx) => ((await ctx.isStaff()) ? {} : ctx.uid && ctx.email ? { email: ctx.email } : NONE),
    cols: STUDENT_COLS, defaults: { status: 'active', courses: [], coursePayments: [] }, check: studentCheck, derive: lowerEmail('email'),
    newKey: async (r) => { const code = str(r.studentCode, 40, 'studentCode'); if (code) await useStudentCode(code); return { studentCode: code || (await nextStudentCode()) }; },
  }),
  // Admin → College registrations; a college itself registers with POST /api/college-registrations
  college_registrations: staffList({
    cols: COLLEGE_COLS, defaults: { status: 'new' }, check: collegeCheck, derive: lowerEmail('collegeEmail'),
    newKey: keyOr('registrationNumber', async () => `CR-${now().getFullYear()}-${String(await nextNumber('collegeRegistration')).padStart(5, '0')}`),
  }),
  // Admin → Batches
  course_batches: staffList({
    cols: BATCH_COLS, defaults: { status: 'open' }, check: batchCheck,
    newKey: keyOr('batchCode', async () => 'BAT-' + String(await nextNumber('courseBatch')).padStart(5, '0')),
  }),
};

// keep only allowed columns, add defaults
function clean(r, defaults, cols, check) {
  const out = { ...defaults };
  for (const c of cols) if (r[c] !== undefined) out[c] = r[c];
  if (check) check(out);
  return out;
}

const SITUATIONS = ['school', 'college', 'graduate', 'working', 'career_break', 'other'];
export function profileCheck(r) {
  str(r.fullName, 120, 'fullName'); str(r.phone, 20, 'phone'); str(r.college, 160, 'college'); str(r.city, 80, 'city'); str(r.address, 150, 'address'); str(r.state, 60, 'state');
  if (r.pinCode != null && r.pinCode !== '' && !/^\d{6}$/.test(String(r.pinCode))) throw new ApiError(400, 'PIN code must be 6 digits', '23514');
  if (r.profilePhoto != null && (typeof r.profilePhoto !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(r.profilePhoto) || r.profilePhoto.length > 300000)) throw new ApiError(400, 'profilePhoto must be a small JPG, PNG or WebP picture', '23514'); str(r.careerGoal, 300, 'careerGoal'); str(r.education, 120, 'education');
  if (r.currentSituation != null && !SITUATIONS.includes(r.currentSituation)) throw new ApiError(400, 'currentSituation is not valid', '23514');
  if (r.hoursPerWeek != null && !(Number.isInteger(+r.hoursPerWeek) && +r.hoursPerWeek >= 0 && +r.hoursPerWeek <= 80)) throw new ApiError(400, 'hoursPerWeek is not valid', '23514');
  if (r.resumeDetails != null) size(r.resumeDetails, 50000, 'resume');
}
function stateCheck(r) { size({ a: r.enrollments, b: r.lmsData }, 500000, 'learner_state'); }
const oneOf = (list, v, name) => { if (v !== undefined && !list.includes(v)) throw new ApiError(400, name + ' is not valid', '23514'); };
const texts = (r, max, names) => names.forEach((k) => str(r[k], max, k));
function studentCheck(r, isNew) {
  if (isNew || r.fullName !== undefined) str(r.fullName, 200, 'fullName', { required: true });
  if (isNew || r.email !== undefined) { str(r.email, 320, 'email', { required: true }); if (!okEmail(String(r.email).trim())) throw new ApiError(400, 'email is not valid', '23514'); }
  texts(r, 200, ['phone', 'college', 'city', 'origin', 'batchName']); str(r.notes, 4000, 'notes');
  oneOf(STUDENT_STATUSES, r.status, 'status');
  if (r.courses !== undefined && !(Array.isArray(r.courses) && r.courses.length <= 100 && r.courses.every((x) => typeof x === 'string' && x.length <= 200))) throw new ApiError(400, 'courses must be a list of course names', '23514');
  if (r.coursePayments !== undefined) {
    if (!Array.isArray(r.coursePayments) || r.coursePayments.length > 200) throw new ApiError(400, 'coursePayments must be a list', '23514');
    r.coursePayments = r.coursePayments.map((p) => ({ courseTitle: str(p && p.courseTitle, 200, 'courseTitle'), amount: +(p && p.amount) || 0,
      ...(p.orderNumber ? { orderNumber: str(p.orderNumber, 60, 'orderNumber') } : {}), ...(p.paidAt && !Number.isNaN(Date.parse(p.paidAt)) ? { paidAt: new Date(p.paidAt) } : {}) }));
  }
}
function collegeCheck(r, isNew) {
  if (isNew || r.collegeName !== undefined) str(r.collegeName, 200, 'collegeName', { required: true });
  if (isNew || r.collegeEmail !== undefined) str(r.collegeEmail, 320, 'collegeEmail', { required: true });
  if (isNew || r.contactPersonName !== undefined) str(r.contactPersonName, 200, 'contactPersonName', { required: true });
  texts(r, 300, ['mobileNumber', 'institutionType', 'studentCount', 'trainingInterest', 'location', 'designation', 'departments', 'studyYear', 'webinarDate']); str(r.notes, 4000, 'notes');
  oneOf(COLLEGE_STATUSES, r.status, 'status');
}
function batchCheck(r, isNew) {
  if (isNew || r.batchName !== undefined) str(r.batchName, 200, 'batchName', { required: true });
  if (isNew || r.courseTitle !== undefined) str(r.courseTitle, 200, 'courseTitle', { required: true });
  texts(r, 200, ['trainerName', 'startsOn', 'timeZone']); str(r.notes, 4000, 'notes');
  if (r.capacity != null && r.capacity !== '' && !(+r.capacity >= 0 && +r.capacity <= 100000)) throw new ApiError(400, 'capacity is not valid', '23514');
  oneOf(BATCH_STATUSES, r.status, 'status');
}
