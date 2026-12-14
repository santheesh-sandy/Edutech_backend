// Access rules per collection for the data API (/rest/v1/<table>): who may read, add, change and delete what.
//   read(ctx)          → a filter (column names) added to every read / update / delete (null = no rows)
//   insert(ctx, row)   → fill defaults and check a new row (throw to refuse)
//   update(ctx)        → the columns that may be changed (null = not allowed)
//   stamp(ctx, set)    → what the server fills in on a change (who and when)
//   touch              → updatedAt = now on every change
//   remove(ctx)        → true when deleting is allowed (rows are still limited by read())
// ctx: { uid, email, role: 'anon' | 'authenticated', isStaff() }
// Column names: models/tables.js.
import { Course, PORTAL_COURSE } from '../models/course.model.js';
import { randomUUID } from 'node:crypto';
import { newId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';

const NONE = null;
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

export const POLICIES = {
  staff: {
    read: (ctx) => staffOrOwn(ctx, 'userId'),
    insert: () => deny('Staff are added by the site owner (npm run make-admin).'),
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

  payment_requests: {
    read: (ctx) => staffOrOwn(ctx, 'userId'),
    // the learner sends the course, the amount, the UTR and the billing address; the server adds who, which title and when
    insert: async (ctx, r) => {
      if (!ctx.uid || (r.userId ?? ctx.uid) !== ctx.uid) deny();
      if ((r.status && r.status !== 'pending') || r.decidedAt || r.decidedBy || r.decisionNote) deny();
      const row = clean(r, { id: String(newId()), userId: ctx.uid, email: ctx.email, status: 'pending', billing: {}, submittedAt: now() }, ['courseNumber', 'amount', 'upiReference', 'billing'], null);
      if (!Number.isInteger(+row.courseNumber) || +row.courseNumber < 1 || +row.courseNumber > 10000) throw new ApiError(400, 'courseNumber is not valid', '23514');
      row.courseNumber = +row.courseNumber;
      if (!(+row.amount > 0 && +row.amount < 1e6)) throw new ApiError(400, 'amount is not valid', '23514');
      row.amount = Math.round(+row.amount * 100) / 100;
      if (!/^[0-9]{12}$/.test(String(row.upiReference))) throw new ApiError(400, 'UTR must be 12 digits', '23514');
      size(row.billing, 4000, 'billing');
      const course = await Course.findOne({ courseNumber: row.courseNumber, isDeleted: { $ne: true }, ...PORTAL_COURSE }, { title: 1 }).lean();
      if (!course) throw new ApiError(400, 'This course is not available.', '23514');
      row.courseTitle = String(course.title || '').slice(0, 200);
      return row;
    },
    update: async (ctx) => ((await ctx.isStaff()) ? ['status', 'decisionNote'] : NONE),
    stamp: (ctx, set) => { if (set.status !== undefined) Object.assign(set, { decidedAt: now(), decidedBy: ctx.uid }); },
    writeFilter: staffOnly,
    check: (r) => {
      if (r.status !== undefined && !['pending', 'approved', 'rejected'].includes(r.status)) throw new ApiError(400, 'status is not valid', '23514');
      str(r.decisionNote, 500, 'decisionNote');
    },
    remove: () => false,
  },

  hub_records: {
    read: async (ctx) => {
      if (await ctx.isStaff()) return {};
      return ctx.uid && ctx.email ? { recordType: 'student', isDeleted: false, email: ctx.email } : NONE;
    },
    insert: async (ctx, r) => {
      const staff = await ctx.isStaff();
      if (!staff && !(['registration', 'college', 'readiness'].includes(r.recordType) && (r.status ?? 'pending') === 'pending' && !r.isDeleted)) deny();
      return clean(r, { recordId: randomUUID(), status: 'pending', isDeleted: false, details: {}, createdAt: now(), updatedAt: now() }, ['recordId', 'recordType', 'status', 'isDeleted', 'details', 'createdAt'], hubCheck);
    },
    update: async (ctx) => ((await ctx.isStaff()) ? ['recordType', 'status', 'isDeleted', 'details'] : NONE),
    writeFilter: staffOnly,
    check: hubCheck,
    touch: true,
    // the "email" column is always the email in details
    derive: (row) => { if (row.details !== undefined) row.email = String((row.details && row.details.email) || '').trim().toLowerCase() || null; },
    remove: (ctx) => ctx.isStaff(),
  },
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
const KINDS = ['registration', 'college', 'student', 'user', 'batch', 'readiness']; // programs are in site_courses
function hubCheck(r) {
  if (r.recordType !== undefined && !KINDS.includes(r.recordType)) throw new ApiError(400, 'recordType is not valid', '23514');
  if (r.status !== undefined && (typeof r.status !== 'string' || !r.status.length || r.status.length > 40)) throw new ApiError(400, 'status is not valid', '23514');
  if (r.details !== undefined && (typeof r.details !== 'object' || Array.isArray(r.details) || r.details === null)) throw new ApiError(400, 'details must be an object', '23514');
  if (r.details !== undefined) size(r.details, 32000, 'record');
}
