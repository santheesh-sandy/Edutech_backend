// The learning portal's data API (/rest/v1/*): read / add / save / change / remove on one collection, with the access
// rules in policies/table-access.policy.js applied to every request. What each request looks like: API.md, section 5.
// Field names are full camelCase names, the same as the MongoDB fields (models/tables.js). An unknown name is refused.
// Inside the server every request becomes one query for runQuery():
//   { action, columns, filters: [[column, op, value]], order: [[column, ascending]], limit, offset, values, returning, single }
import { TABLES, nextNumber, User, OnlinePayment, LearnerEnrollment, LearnerSubscription } from '../models/index.js';
import { toDoc, toRow, columnOf, dbValue, dbFilter, pkFilter, validKey } from '../models/tables.js';
import { POLICIES } from '../policies/table-access.policy.js';
import { COURSE_RECORD_FIELDS, COURSE_PAGE_FIELDS, PORTAL_COURSE } from '../models/course.model.js';
import { splitParts, saveParts, withParts } from '../models/course-parts.js';
import { splitProgress, saveProgressParts, removeProgressParts, withProgressParts } from '../models/learner-progress-parts.js';
import { saveEnrollments, removeEnrollments, withEnrollments, relinkCourse } from '../models/learner-enrollments.js';
import { fromFlat } from '../models/flat-fields.js';
import { ObjectId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';
import { checkPageAddress, newCoursePage } from './course-page.js';
import { guardEnrollments } from './enrollment-guard.js';
import { guardProgress } from './progress-guard.js';
import { createCoursePurge } from './course-purge.js';
import { eraseAccounts } from './account-erase.js';
import { ambassadorBadge } from './ambassador.service.js';
import { openWaitingRegistrations, billingOf } from './registration-access.js';

// per table: the fields of a GET answer (unless ?fields= asks for fewer), the fields sent back after a change, the date
// used by ?since=, and the field ?mine=true compares with the signed-in account
const ANSWERS = {
  profiles: { mine: 'userId',
    read: 'userId,email,fullName,phone,college,address,city,state,pinCode,currentSituation,careerGoal,hoursPerWeek,education,profilePhoto',
    saved: 'fullName,phone,college,address,city,state,pinCode,currentSituation,careerGoal,hoursPerWeek,education,updatedAt' },
  learner_state: { mine: 'userId', read: 'userId,enrollments,lmsData', saved: 'updatedAt' },
  doubts: { mine: 'userId', date: 'askedAt', read: 'questionNumber,userId,question,courseName,answerText,answeredAt,askedAt', saved: 'questionNumber,question,answerText,answeredAt' },
  student_records: { mine: 'email', date: 'createdAt', read: 'studentCode,fullName,email,phone,college,city,origin,courses,coursePayments,batchName,status,loginMethod,notes,createdAt,updatedAt', saved: 'studentCode,email,status' },
  college_registrations: { date: 'createdAt', saved: 'registrationNumber,collegeName,status',
    read: 'registrationNumber,collegeName,collegeEmail,contactPersonName,mobileNumber,institutionType,studentCount,trainingInterest,status,location,designation,departments,studyYear,webinarDate,notes,createdAt,updatedAt' },
  course_batches: { date: 'createdAt', read: 'batchCode,batchName,courseTitle,trainerName,startsOn,timeZone,capacity,status,notes,createdAt,updatedAt', saved: 'batchCode,batchName,status' },
  site_courses: { read: 'courseNumber,content,isDeleted', saved: 'courseNumber,isDeleted,updatedAt' },
};
const bad = (m) => { throw new ApiError(400, m, 'PGRST100'); };
const wholeNumber = (v, name) => (/^\d{1,7}$/.test(v) ? +v : bad(name + ' must be a whole number'));
const bodyRows = (body) => {
  const list = Array.isArray(body) ? body : [body];
  if (!list.length || !list.every((v) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length)) bad('Send the fields to save as a JSON object');
  return body;
};

const OPS = { eq: '$eq', neq: '$ne', gt: '$gt', gte: '$gte', lt: '$lt', lte: '$lte', in: '$in' };

// refuse a row with a name that is not a column
function checkCols(table, row) {
  for (const k of Object.keys(row)) columnOf(table, k);
  return row;
}
const field = (table, col) => columnOf(table, col).path;
// filter values are plain text, numbers, true/false or null (lists of those for "in"): never objects, so a value
// like {"$ne": null} cannot become a MongoDB operator (NoSQL injection)
const plain = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
function filterOf(table, filters = []) {
  const and = [];
  if (!Array.isArray(filters) || filters.length > 20) throw new ApiError(400, 'filters must be a list (at most 20)', 'PGRST100');
  for (const item of filters) {
    if (!Array.isArray(item)) throw new ApiError(400, 'Each filter is [column, operator, value]', 'PGRST100');
    const [col, op, val] = item;
    if (typeof col !== 'string') throw new ApiError(400, 'Invalid filter column', 'PGRST100');
    if (!(plain(val) || (Array.isArray(val) && val.length <= 1000 && val.every(plain)))) throw new ApiError(400, 'Filter values must be plain values', 'PGRST100');
    const f = field(table, col);
    if (op === 'is') {
      if (!(val === null || val === 'null' || typeof val === 'boolean')) throw new ApiError(400, 'is() takes null, true or false', 'PGRST100');
      and.push({ [f]: val === null || val === 'null' ? null : val }); continue;
    }
    if (!OPS[op]) throw new ApiError(400, `Unsupported filter ${op}`, 'PGRST100');
    if (op === 'in' && !Array.isArray(val)) throw new ApiError(400, 'in() needs a list', 'PGRST100');
    and.push({ [f]: { [OPS[op]]: dbValue(table, col, val) } });
  }
  return and;
}
// a course row in MongoDB names → the flat course document + its modules, lessons, quiz questions and capstones
function splitCourse(flat, courseId, courseNumber) {
  const rec = {}, content = {};
  for (const [k, v] of Object.entries(flat)) (COURSE_RECORD_FIELDS.includes(k) ? rec : content)[k] = v;
  const { course, parts } = splitParts(content, courseId, rec.courseNumber ?? courseNumber);
  return { doc: { ...rec, ...course }, parts };
}
// documents as stored → documents with their parts put back (courses; learner progress when lmsData is asked for)
const asksFor = (columns, col) => !columns || columns === '*' || String(columns).split(',').map((s) => s.trim()).includes(col);
// (learner progress: enrolments come from learnerEnrollments, the four lmsData parts from their collections)
async function loadDocs(table, docs, columns) {
  if (table === 'site_courses') return withParts(docs);
  if (table !== 'learner_state') return docs;
  let out = docs;
  if (asksFor(columns, 'enrollments')) out = await withEnrollments(out);
  if (asksFor(columns, 'lmsData')) out = await withProgressParts(out);
  return out;
}

// a value that must be unique (a student's email, a code) is used by another record
const alreadyThere = (table, e) => new ApiError(409, table === 'student_records' && e.keyPattern && e.keyPattern.email ? 'A student with this email is already in the list.' : 'This record already exists.', '23505');
// write a change; course content is stored as top-level fields, so new content also removes the fields it no longer has
async function applySet(Model, table, ids, apiSet) {
  if (!ids.length || !Object.keys(apiSet).length) return;
  const set = toDoc(table, apiSet);
  // learner progress: enrolments (first: the rest links to them), then quiz results, resume, job applications and
  // certificates go to their own collections
  if (table === 'learner_state' && (set.enrollments !== undefined || set.lmsData !== undefined)) {
    const owners = (await Model.find({ _id: { $in: ids } }, { userId: 1 }).lean()).map((d) => d.userId).filter((x) => x != null);
    if (set.enrollments !== undefined) { for (const u of owners) await saveEnrollments(u, set.enrollments); delete set.enrollments; }
    if (set.lmsData !== undefined) {
      const { rest, parts } = splitProgress(set.lmsData);
      for (const u of owners) await saveProgressParts(u, parts);
      set.lmsData = rest;
    }
  }
  if (table !== 'site_courses' || apiSet.content === undefined) {
    try {
      if (Object.keys(set).length) await Model.updateMany({ _id: { $in: ids } }, { $set: set });
    } catch (e) { throw e && e.code === 11000 ? alreadyThere(table, e) : e; }
    return;
  }
  for (const d of await Model.find({ _id: { $in: ids } }).lean()) {
    const { doc, parts } = splitCourse(set, d._id, d.courseNumber);
    const unset = Object.fromEntries(Object.keys(d).filter((k) => !COURSE_RECORD_FIELDS.includes(k) && !COURSE_PAGE_FIELDS.includes(k) && !(k in doc)).map((k) => [k, '']));
    // a changed page address: the old one keeps opening the page
    const moved = d.slug && doc.slug && doc.slug !== d.slug ? { $addToSet: { slugAliases: d.slug } } : {};
    await Model.updateOne({ _id: d._id }, { $set: doc, ...(Object.keys(unset).length ? { $unset: unset } : {}), ...moved });
    await saveParts(d._id, parts);
    // modules, lessons or test questions may have changed: the learners of this course get their progress worked out again
    if (d.courseNumber != null) relinkCourse(d.courseNumber).catch(() => {});
  }
}
const keepContent = (v) => {
  if (!v || v.isDeleted !== true || !v.content || Object.keys(v.content).length) return v;
  const { content, ...rest } = v;
  return rest;
};
const all = (parts) => { const p = parts.filter((x) => x && Object.keys(x).length); return p.length ? { $and: p } : {}; };

export function createDataService({ courses, s3 }) {
  const coursePurge = createCoursePurge({ s3 });
  async function run(table, ctx, b = {}) {
    if (table !== 'site_courses' || (b.action || 'select') === 'select') return runQuery(table, ctx, b);
    try { return await runQuery(table, ctx, b); } finally { forgetCourses(); } // a saved course shows at once
  }
  // the name and phone are also kept on the sign-in account: saving the profile updates both, in one request
  // (a profile can only be changed by its owner, so the account is always the caller's own)
  async function syncAccount(ctx, values) {
    const sent = (k) => values.some((v) => v && v[k] !== undefined);
    if (!sent('fullName') && !sent('phone')) return;
    const p = await TABLES.profiles.model.findOne(pkFilter('profiles', ctx.uid), { fullName: 1, phone: 1 }).lean();
    if (!p) return;
    const set = {};
    if (sent('fullName') && p.fullName) set.fullName = p.fullName; // an account always keeps a name
    if (sent('phone')) set.phone = p.phone || null;
    if (Object.keys(set).length) await User.updateOne({ _id: dbValue('profiles', 'userId', ctx.uid) }, { $set: set });
  }
  async function runQuery(table, ctx, b) {
    const T = TABLES[table], pol = POLICIES[table];
    if (!T || !pol) throw new ApiError(404, `Unknown table ${table}`, '42P01');
    const Model = T.model;
    const rawRead = await pol.read(ctx);
    const readF = rawRead === null ? null : dbFilter(table, rawRead);
    const userF = filterOf(table, b.filters);
    const action = b.action || 'select';
    // course data saved by Admin: keep permanent S3 addresses, never the short-lived media links staff were given
    if (table === 'site_courses' && b.values) {
      const fix = (v) => (v && typeof v === 'object' && v.content ? { ...v, content: courses.toStored(v.content) } : v);
      b = { ...b, values: await courses.restoreQuizzes(await courses.restoreImages(Array.isArray(b.values) ? b.values.map(fix) : fix(b.values))) };
      const filterId = (Array.isArray(b.filters) ? b.filters : []).find((f) => Array.isArray(f) && f[0] === T.pk && f[1] === 'eq');
      // "isDeleted" with no content only marks the course: its lessons, quizzes and page stay, so it can be restored
      b.values = Array.isArray(b.values) ? b.values.map(keepContent) : keepContent(b.values);
      // the fee: 0 is a free course; a wrong one is refused, not saved
      for (const v of [].concat(b.values)) {
        const f = v && v.content && v.content.fee;
        if (f != null && !(typeof f === 'number' && Number.isFinite(f) && f >= 0)) throw new ApiError(400, 'The course fee must be 0 (free) or more.', '23514');
      }
      for (const v of [].concat(b.values)) await checkPageAddress(v, v && v.courseNumber != null ? v.courseNumber : filterId && filterId[2]);
    }
    let rows = null;
    const fetchIds = async (ids) => (await loadDocs(table, await Model.find({ _id: { $in: ids } }).lean(), b.columns)).map((d) => toRow(table, d, b.columns));
    const writeF = async () => {
      const wf = pol.writeFilter ? await pol.writeFilter(ctx) : {};
      return wf === null ? null : dbFilter(table, wf);
    };

    if (action === 'select') {
      if (readF === null) rows = [];
      else {
        let q = Model.find(all([readF, ...userF]));
        if (Array.isArray(b.order) && b.order.length) q = q.sort(Object.fromEntries(b.order.map(([c, asc]) => [field(table, c), asc === false ? -1 : 1])));
        if (b.offset) q = q.skip(Math.max(0, +b.offset | 0));
        rows = (await loadDocs(table, await q.limit(Math.min(+b.limit || 5000, 5000)).lean(), b.columns)).map((d) => toRow(table, d, b.columns));
      }
    } else if (action === 'insert' || action === 'upsert') {
      const list = Array.isArray(b.values) ? b.values : [b.values];
      if (!list.length || list.length > 1000) throw new ApiError(400, 'Send 1 to 1000 rows', 'PGRST100');
      const done = [];
      for (const v of list) {
        if (!v || typeof v !== 'object') throw new ApiError(400, 'Each row must be an object', 'PGRST100');
        checkCols(table, v);
        let key = v[T.pk];
        if (key === undefined && (table === 'profiles' || table === 'learner_state')) key = ctx.uid;
        const existing = action === 'upsert' && key != null ? await Model.exists(pkFilter(table, key)) : null;
        if (existing) {
          // upsert onto an existing row = update of that row
          const cols = await pol.update(ctx);
          if (!cols) throw new ApiError(403, 'Not allowed to change this row', '42501');
          const wf = await writeF();
          if (readF === null || wf === null || !(await Model.exists(all([{ _id: existing._id }, readF, wf])))) throw new ApiError(403, 'new row violates row-level security policy', '42501');
          const set = {};
          for (const [k, val] of Object.entries(v)) if (k !== T.pk && cols.includes(k)) set[k] = val;
          if (pol.check) pol.check(set);
          if (pol.derive) pol.derive(set);
          if (pol.stamp) pol.stamp(ctx, set);
          if (table === 'learner_state' && set.enrollments !== undefined) set.enrollments = await guardEnrollments(ctx, set.enrollments);
          if (table === 'learner_state' && set.lmsData !== undefined) set.lmsData = await guardProgress(ctx, set.lmsData);
          if (pol.touch) set.updatedAt = new Date().toISOString();
          await applySet(Model, table, [existing._id], set);
          done.push(existing._id);
        } else {
          const row = await pol.insert(ctx, v);
          if (table === 'site_courses') await newCoursePage(row);
          if (pol.derive) pol.derive(row);
          if (table === 'learner_state') row.enrollments = await guardEnrollments(ctx, row.enrollments);
          if (table === 'learner_state' && row.lmsData !== undefined) row.lmsData = await guardProgress(ctx, row.lmsData);
          if (table === 'doubts' && row.questionNumber == null) row.questionNumber = await nextNumber('questionNumber');
          try {
            let doc = toDoc(table, row), parts = null, progressParts = null;
            if (table === 'site_courses') { const courseId = new ObjectId(); ({ doc, parts } = splitCourse(doc, courseId)); Object.assign(doc, { _id: courseId, courseType: 'portal', sortOrder: 100 + doc.courseNumber, createdAt: new Date() }); }
            if (table === 'learner_state' && doc.lmsData !== undefined) { const s = splitProgress(doc.lmsData); doc.lmsData = s.rest; progressParts = s.parts; }
            const enrollments = table === 'learner_state' ? doc.enrollments : undefined;
            if (table === 'learner_state') delete doc.enrollments;
            const r = await Model.collection.insertOne(doc);
            if (parts) await saveParts(r.insertedId, parts);
            if (enrollments !== undefined && doc.userId != null) await saveEnrollments(doc.userId, enrollments);
            if (progressParts && doc.userId != null) await saveProgressParts(doc.userId, progressParts);
            done.push(r.insertedId);
          } catch (e) {
            throw e && e.code === 11000 ? alreadyThere(table, e) : e;
          }
        }
      }
      if (b.returning) rows = await fetchIds(done);
    } else if (action === 'update') {
      const cols = await pol.update(ctx);
      if (!cols) throw new ApiError(403, 'Not allowed to change these rows', '42501');
      const v = checkCols(table, b.values || {});
      for (const k of Object.keys(v)) if (!cols.includes(k)) throw new ApiError(403, `Not allowed to change ${k}`, '42501');
      if (!userF.length) throw new ApiError(400, 'UPDATE requires a WHERE clause', '21000');
      const wf = await writeF();
      if (readF === null || wf === null) rows = [];
      else {
        const set = { ...v };
        if (pol.check) pol.check(set);
        if (pol.derive) pol.derive(set);
        if (pol.stamp) pol.stamp(ctx, set);
        if (pol.touch) set.updatedAt = new Date().toISOString();
        if (table === 'learner_state' && set.enrollments !== undefined) set.enrollments = await guardEnrollments(ctx, set.enrollments);
        if (table === 'learner_state' && set.lmsData !== undefined) set.lmsData = await guardProgress(ctx, set.lmsData);
        const ids = (await Model.find(all([readF, wf, ...userF]), { _id: 1 }).lean()).map((d) => d._id);
        await applySet(Model, table, ids, set);
        if (b.returning) rows = await fetchIds(ids);
      }
    } else if (action === 'delete') {
      if (!(await pol.remove(ctx))) throw new ApiError(403, 'Not allowed to delete', '42501');
      if (!userF.length) throw new ApiError(400, 'DELETE requires a WHERE clause', '21000');
      const gone = readF === null ? [] : await loadDocs(table, await Model.find(all([readF, ...userF])).lean(), b.columns);
      // a course: erased with its content; a built-in course keeps a small deleted marker (course-purge.js)
      if (gone.length && table === 'site_courses') await coursePurge.purge(await Model.find({ _id: { $in: gone.map((d) => d._id) } }).lean(), ctx.uid);
      else if (gone.length) {
        // a deleted student: their account and everything stored for it is erased too (account-erase.js)
        const accounts = table === 'student_records' ? gone.map((d) => d.email).filter(Boolean) : [];
        await Model.deleteMany({ _id: { $in: gone.map((d) => d._id) } });
        if (accounts.length) await eraseAccounts(accounts, { byUserId: ctx.uid });
      }
      if (gone.length && table === 'learner_state') { await removeProgressParts(gone.map((d) => d.userId)); await removeEnrollments(gone.map((d) => d.userId)); }
      if (b.returning) rows = gone.map((d) => toRow(table, d, b.columns));
    } else throw new ApiError(400, 'Unknown action', 'PGRST100');

    if (table === 'profiles' && action !== 'select') await syncAccount(ctx, [].concat(b.values));

    // course files: links only for enrolled learners and staff
    if (table === 'site_courses' && rows) rows = await courses.viewRows(rows, ctx);

    if (b.single && rows) {
      if (rows.length > 1 || (b.single === 'one' && rows.length === 0)) throw new ApiError(406, 'JSON object requested, multiple (or no) rows returned', 'PGRST116');
      return rows[0] || null;
    }
    return rows;
  }

  /* ---------- the requests of /rest/v1/* (controllers/data.controller.js) ---------- */
  // GET ?<field>=<value>&mine=true&since=<date>&fields=a,b&sort=-createdAt&limit=20&offset=0  (all optional)
  async function read(table, ctx, query = {}) {
    const T = TABLES[table], A = ANSWERS[table], { fields, sort, limit, offset, since, mine, ...equal } = query;
    for (const [k, v] of Object.entries(query)) if (typeof v !== 'string') bad(k + ' must be given once, as plain text');
    const filters = Object.entries(equal).map(([name, v]) => {
      if (name === T.pk) return [name, 'in', v.split(',')]; // one or more ids: ?courseNumber=2,7
      return [name, 'eq', name.startsWith('is') ? v === 'true' : v];
    });
    if (mine !== undefined) {
      if (mine !== 'true' || !A.mine) bad('mine can only be true');
      if (!ctx.uid) return [];
      filters.push([A.mine, 'eq', A.mine === 'email' ? ctx.email : ctx.uid]);
    }
    if (since !== undefined) {
      if (!A.date || Number.isNaN(Date.parse(since))) bad('since must be a date');
      filters.push([A.date, 'gt', since]);
    }
    return run(table, ctx, { columns: fields || A.read, filters,
      order: sort ? [[sort.replace(/^-/, ''), !sort.startsWith('-')]] : undefined,
      limit: limit === undefined ? undefined : wholeNumber(limit, 'limit'), offset: offset === undefined ? undefined : wholeNumber(offset, 'offset') });
  }
  // the answer is the saved record (a list when a list was sent)
  const write = (action) => (table, ctx, body) => run(table, ctx, { action, values: bodyRows(body), returning: true, columns: ANSWERS[table].saved, single: Array.isArray(body) ? undefined : 'one' });
  const add = write('insert'), save = write('upsert');
  async function change(table, ctx, id, body) {
    if (!validKey(table, id)) throw new ApiError(404, 'Not found', 'not_found');
    const rows = await run(table, ctx, { action: 'update', values: bodyRows(body), filters: [[TABLES[table].pk, 'eq', id]], returning: true, columns: ANSWERS[table].saved });
    if (!rows.length) throw new ApiError(404, 'Not found', 'not_found');
    return rows[0];
  }
  // { ids: [...] } → the ids that were deleted
  async function remove(table, ctx, body) {
    const { pk } = TABLES[table], ids = body && body.ids;
    if (!Array.isArray(ids) || !ids.length) bad('Send the ids to delete: { "ids": [ … ] }');
    return (await run(table, ctx, { action: 'delete', filters: [[pk, 'in', ids]], returning: true, columns: pk })).map((x) => x[pk]);
  }

  // GET /rest/v1/course-catalog: the course list every visitor of the portal loads
  // The courses are kept in memory for a minute, and read again at once after Admin saves one. What each caller may see
  // (video links, quiz questions) is still worked out on every request.
  let kept = null;
  const forgetCourses = () => { kept = null; };
  async function readCourses() {
    const docs = await withParts(await TABLES.site_courses.model.find(PORTAL_COURSE).sort({ courseNumber: 1 }).lean());
    const map = await courses.coverMap();
    return Promise.all(docs.map((d) => courses.imageLink(toRow('site_courses', d, 'courseNumber,content,isDeleted'), map)));
  }
  async function courseCatalog(ctx) {
    if (!kept || Date.now() - kept.at > 60000) {
      const mine = kept = { at: Date.now(), rows: readCourses() };
      mine.rows.catch(() => { if (kept === mine) kept = null; }); // a failed read is not kept
    }
    return courses.viewRows(await kept.rows, ctx);
  }

  // A single dashboard read, always scoped to the authenticated account, even for staff.
  async function learnerDashboard(ctx) {
    await openWaitingRegistrations(ctx); // a course paid on the Fee Payment form before this account was made
    const filters = [['userId', 'eq', ctx.uid]];
    const [profile, progress, students, ambassador] = await Promise.all([
      run('profiles', ctx, { filters, single: 'maybe',
        columns: 'fullName,phone,college,address,city,state,pinCode,currentSituation,careerGoal,hoursPerWeek,education,profilePhoto' }),
      run('learner_state', ctx, { filters, single: 'maybe', columns: 'enrollments,lmsData' }),
      run('student_records', ctx, { filters: [['email', 'eq', ctx.email]], columns: 'studentCode,fullName,courses,coursePayments,batchName,status', limit: 1 }),
      ambassadorBadge(ctx),
    ]);
    return { profile, progress, student: students[0] || null, ambassador, payments: await programPayments(ctx, students[0]) };
  }

  // one paid order as Admin → Payments and the learner's Profile show it, with what its invoice needs
  const orderPayment = (o) => { const r = fromFlat('registration', o); return { orderNumber: o.orderNumber, email: o.email, fullName: r.name || '', phone: r.phone || '', courseTitle: o.courseTitle, amount: o.amount, listPrice: o.listPrice || o.amount,
    couponCode: o.couponCode || '', trackingId: o.trackingId || '', paymentMode: o.paymentMode || '', invoiceNumber: o.invoiceNumber || '', billing: billingOf(o), paidAt: o.completedAt || o.createdAt, isWaiting: o.purpose === 'registration' && !o.accessOpenedAt }; };
  const FORM_PAID = { purpose: { $in: ['registration', 'program'] }, status: 'paid' };
  // the learner's own Google program payments that have an invoice (their email, or an order on their student record)
  async function programPayments(ctx, student) {
    const orders = ((student && student.coursePayments) || []).map((p) => p.orderNumber).filter(Boolean);
    const list = await OnlinePayment.find({ ...FORM_PAID, invoiceNumber: { $gt: '' }, $or: [{ email: String(ctx.email || '-').toLowerCase() }, { orderNumber: { $in: orders } }] }).sort({ completedAt: -1 }).limit(50).lean();
    return list.map(orderPayment);
  }

  // paid, without an enrolment that shows it: Fee Payment form (Google programs, payers who have no account yet) and
  // packages whose courses are not opened yet
  async function formPayments() {
    const list = await OnlinePayment.find(FORM_PAID).sort({ completedAt: -1 }).limit(1000).lean();
    const enrolled = new Set((await LearnerEnrollment.find({ orderNumber: { $in: list.map((o) => o.orderNumber) } }, { orderNumber: 1 }).lean()).map((e) => e.orderNumber));
    const subs = await LearnerSubscription.find({ amountPaid: { $gt: 0 }, $or: [{ coursesUnlocked: { $exists: false } }, { coursesUnlocked: { $size: 0 } }] }).sort({ createdAt: -1 }).limit(1000).lean();
    const packs = subs.map((s) => ({ orderNumber: s.orderNumber || '', email: s.email, fullName: '', phone: '', courseTitle: (s.packageName || s.packageCode) + ' package', amount: s.amountPaid, couponCode: s.couponCode || '',
      trackingId: s.paymentReference || '', paymentMethod: s.paymentMethod || '', invoiceNumber: s.invoiceNumber || '', paidAt: s.startsOn || s.createdAt, isWaiting: false, isPackage: true }));
    return packs.concat(list.filter((o) => !enrolled.has(o.orderNumber)).map(orderPayment));
  }

  // The overview, the learners and the payments use the same enrollments, questions and student records.
  async function staffDashboard(ctx) {
    const [questions, profiles, progress, staff, students, payments, ownProfile] = await Promise.all([
      run('doubts', ctx, { columns: 'questionNumber,userId,question,courseName,answerText,answeredAt,askedAt', order: [['askedAt', false]], limit: 500 }),
      run('profiles', ctx, { columns: 'userId,email,fullName,phone,college,city' }),
      run('learner_state', ctx, { columns: 'userId,enrollments,lmsData' }),
      run('staff', ctx, { columns: 'userId' }),
      run('student_records', ctx, { columns: ANSWERS.student_records.read, order: [['createdAt', false]] }),
      formPayments(),
      run('profiles', ctx, { filters: [['userId', 'eq', ctx.uid]], columns: 'profilePhoto', single: 'maybe' }),
    ]);
    // the emails of the staff: the portal keeps them out of its learner lists, also without a learner profile
    const mails = new Map((await User.find({ _id: { $in: staff.map((s) => s.userId) } }, { email: 1 }).lean()).map((u) => [String(u._id), u.email]));
    staff.forEach((s) => { s.email = mails.get(String(s.userId)) || null; });
    // when each learner registered: Admin → Learners shows the newest first
    const joined = new Map((await User.find({ _id: { $in: profiles.map((p) => p.userId) } }, { createdAt: 1 }).lean()).map((u) => [String(u._id), u.createdAt]));
    profiles.forEach((p) => { p.registeredAt = joined.get(String(p.userId)) || null; });
    return { questions, profiles, progress, staff, students, payments, avatar: ownProfile?.profilePhoto || null };
  }

  return { read, add, save, change, remove, courseCatalog, learnerDashboard, staffDashboard, forgetCourses };
}
