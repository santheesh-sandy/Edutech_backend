// Live internships and jobs (collection liveJobs): collected every Friday from the openings list (job-feed.js), matched to the
// InGage courses by title (job-course-match.js) and stored. Internships and jobs only: openings that fit no
// course, and apprenticeships, are not kept.
//   refresh()         reads the list now and updates the database → { found, matched, added, closed }
//   refreshIfDue()    the same, once a week: from Friday 6:00 am India time (a failed try again after an hour); two servers never do it together
//   start()           checks every 10 minutes (server.js)
//   Openings added by staff (company-opening.service.js) come first in every list; the Friday update never touches them.
//   list('6,17')      what visitors see: open, not hidden, last date not passed; with course numbers, only those courses
//   adminList(), setHidden()   Admin → Jobs & internships
// The list is another website: when it cannot be read, or suddenly has almost nothing, the stored openings stay as they are.
import { LiveJob, Course, Counter } from '../models/index.js';
import { LIVE_JOB_TYPES } from '../models/live-job.model.js';
import { ApiError } from '../utils/api-error.js';
import { toObjectId } from '../utils/ids.js';
import { readFeed } from './job-feed.js';
import { coursesFor } from './job-course-match.js';

const NAME = 'liveJobsUpdate', DAY = 864e5, HOUR = 36e5, WEEK = 7 * DAY, STALE = 30 * DAY, KEEP = 90 * DAY;
const FIRST_FRIDAY = Date.UTC(1970, 0, 2, 0, 30); // Friday 6:00 am India time; every update day is whole weeks later
export const lastFriday = (now) => new Date(FIRST_FRIDAY + Math.floor((+now - FIRST_FRIDAY) / WEEK) * WEEK);
// visitors see the job only: pay and the apply link stay in the database (Admin can open the link)
const PUBLIC = { _id: 0, jobKey: 1, jobType: 1, title: 1, companyName: 1, location: 1, cities: 1, experience: 1, courseNumbers: 1, lastDateText: 1, closesAt: 1, checkedAt: 1 };
const FACTS = ['jobType', 'title', 'companyName', 'location', 'cities', 'payText', 'monthlyPay', 'experience', 'applyLink', 'sourceName', 'courseNumbers', 'lastDateText', 'closesAt', 'checkedAt'];
const visibleCourses = () => Course.find({ courseNumber: { $gt: 0 }, courseType: { $nin: ['google', 'jobRole'] }, isDeleted: { $ne: true }, isHidden: { $nin: [true, 1] } }, { _id: 0, courseNumber: 1, title: 1, jobRoles: 1 }).sort({ courseNumber: 1 }).lean();
const openNow = (now) => ({ isOpen: true, jobType: { $in: LIVE_JOB_TYPES }, updatedAt: { $gte: new Date(+now - STALE) }, $or: [{ closesAt: null }, { closesAt: { $gte: now } }] });

export function createLiveJobsService({ config, companyOpenings, fetch: doFetch, log = console.log }) {
  const on = () => !!config.jobFeedUrl;
  // value: the last try; lastUpdatedAt: the last update that worked
  const note = (set) => Counter.updateOne({ name: NAME }, { $set: set }, { upsert: true });
  let running = null;

  async function update(now) {
    const [all, courses] = await Promise.all([readFeed({ url: config.jobFeedUrl, sheetId: config.jobSheetId, fetch: doFetch, now }), visibleCourses()]);
    if (!courses.length) throw new Error('No courses to match the openings with');
    const rows = all.map((j) => ({ ...j, courseNumbers: coursesFor(j.title, courses) })).filter((j) => j.courseNumbers.length);
    const before = await LiveJob.countDocuments({ isOpen: true });
    if (!rows.length || (before >= 40 && rows.length < before / 5)) throw new Error(`The openings list has only ${rows.length} matching openings (${before} before): nothing was changed`);
    const r = await LiveJob.bulkWrite(rows.map((j) => ({ updateOne: {
      filter: { jobKey: j.jobKey }, upsert: true,
      update: { $set: { ...Object.fromEntries(FACTS.map((k) => [k, j[k]])), isOpen: true, updatedAt: now }, $setOnInsert: { isHidden: false, createdAt: now } },
    } })), { ordered: false });
    const gone = await LiveJob.updateMany({ isOpen: true, jobKey: { $nin: rows.map((j) => j.jobKey) } }, { $set: { isOpen: false, updatedAt: now } });
    await LiveJob.deleteMany({ isOpen: false, updatedAt: { $lt: new Date(+now - KEEP) } });
    return { found: all.length, matched: rows.length, added: r.upsertedCount, closed: gone.modifiedCount };
  }
  async function refresh(now = new Date()) {
    if (!on()) throw new ApiError(409, 'Automatic openings are switched off on the server (JOB_FEED_URL).');
    if (running) return running;
    running = (async () => {
      try {
        const r = await update(now);
        await note({ value: +now, lastUpdatedAt: now, foundCount: r.found, matchedCount: r.matched, addedCount: r.added, closedCount: r.closed, lastError: '' });
        return r;
      } catch (e) {
        await note({ value: +now, lastError: String((e && e.message) || e).slice(0, 300), lastErrorAt: now }).catch(() => {});
        throw e;
      }
    })();
    try { return await running; } finally { running = null; }
  }
  // → 'done' | 'not-due' | 'off' | 'taken' (another server does it)
  async function refreshIfDue(now = new Date()) {
    if (!on()) return 'off';
    const last = await Counter.findOne({ name: NAME }).lean();
    if (last && (+(last.lastUpdatedAt || 0) >= +lastFriday(now) || +now - last.value < HOUR)) return 'not-due';
    // claimed first: a server that stops half-way leaves it free again after an hour
    if (last) { if (!(await Counter.updateOne({ name: NAME, value: last.value }, { $set: { value: +now } })).modifiedCount) return 'taken'; } else await note({ value: +now });
    await refresh(now);
    return 'done';
  }
  function start() {
    if (!on()) { log('Automatic job openings are off (JOB_FEED_URL=none).'); return null; }
    const tick = () => refreshIfDue().then((r) => { if (r === 'done') log('[live-jobs] openings updated'); }, (e) => log(`[live-jobs] not updated, trying again in an hour: ${e && e.message}`));
    tick();
    const t = setInterval(tick, 10 * 60000);
    t.unref();
    return t;
  }

  const status = async () => {
    const s = await Counter.findOne({ name: NAME }).lean() || {};
    return { isOn: on(), updatedAt: s.lastUpdatedAt || null, found: s.foundCount || 0, matched: s.matchedCount || 0, added: s.addedCount || 0, closed: s.closedCount || 0, error: s.lastError || '' };
  };
  async function list(only) {
    const now = new Date(), ask = only === undefined ? null : String(only).split(',').slice(0, 100).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const [rows, courses, s, added] = await Promise.all([
      LiveJob.find({ ...openNow(now), isHidden: { $ne: true }, ...(ask && { courseNumbers: { $in: ask } }) }, PUBLIC).sort({ closesAt: 1, _id: 1 }).limit(1500).lean(), visibleCourses(), status(), companyOpenings.visible(ask),
    ]);
    // a course hidden since the last update is not named
    const names = new Set(courses.map((c) => c.courseNumber).filter((n) => !ask || ask.includes(n)));
    const data = [...added, ...rows.map(({ jobKey, ...j }) => ({ id: jobKey, ...j }))].map((j) => ({ ...j, courseNumbers: (j.courseNumbers || []).filter((n) => names.has(n)) })).filter((j) => j.courseNumbers.length);
    const used = new Set(data.flatMap((j) => j.courseNumbers));
    return { data, courses: courses.filter((c) => used.has(c.courseNumber)).map((c) => ({ courseNumber: c.courseNumber, title: c.title })), updatedAt: s.updatedAt };
  }
  async function adminList() {
    const [rows, courses, s, added] = await Promise.all([LiveJob.find(openNow(new Date()), { ...PUBLIC, _id: 1, applyLink: 1, sourceName: 1, isHidden: 1, createdAt: 1 }).sort({ createdAt: -1, _id: 1 }).limit(1500).lean(), visibleCourses(), status(), companyOpenings.list()]);
    return { data: rows.map(({ _id, jobKey, ...j }) => ({ id: String(_id), ...j })), added, courses: courses.map((c) => ({ courseNumber: c.courseNumber, title: c.title })), status: s };
  }
  async function setHidden(ctx, id, isHidden) {
    if (typeof isHidden !== 'boolean') throw new ApiError(400, 'isHidden must be true or false');
    const own = await companyOpenings.setHidden(ctx, id, isHidden);
    if (own) return own;
    const _id = toObjectId(id), j = _id && await LiveJob.findOneAndUpdate({ _id }, { $set: { isHidden } }, { returnDocument: 'after', lean: true });
    if (!j) throw new ApiError(404, 'Opening not found');
    return { id: String(j._id), isHidden: j.isHidden };
  }
  // Admin's "Update now": the reason is shown instead of a plain server error
  async function refreshNow() {
    try { return await refresh(); } catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(502, `Not updated: ${(e && e.message) || 'the openings list did not answer'}`); }
  }
  return { refresh, refreshIfDue, refreshNow, start, list, adminList, setHidden };
}
