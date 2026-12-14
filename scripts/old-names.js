// Names used before December 2026, for copy-to-new-names.js only (the API and MongoDB use full names everywhere now).
// Course content: the short keys ↔ the full names stored in MongoDB.
// Unknown keys are kept as they are, in both directions. Job listings (999999) and hackathons (999998) are stored
// unchanged.
const rename = (map) => ({ toDb: map, toApi: Object.fromEntries(Object.entries(map).map(([a, b]) => [b, a])) });

const COURSE = rename({
  t: 'title', d: 'category', e: 'icon', img: 'coverImage', s: 'summary', h: 'durationHours', f: 'fee', mode: 'deliveryMode',
  soon: 'comingSoon', hid: 'isHidden', k: 'skills', l: 'learningOutcomes', o: 'projectOutcomes', jr: 'jobRoles',
  ind: 'industries', pre: 'prerequisites', sal: 'salaryRanges', jobs: 'jobIndexes', caps: 'capstoneProjects',
  mediaBase: 'mediaBaseUrl', cur: 'curriculum',
});
const MODULE = rename({ u: 'moduleCode', t: 'title', ls: 'lessons', qs: 'quiz' });
const LESSON = rename({ u: 'lessonCode', ty: 'type', t: 'title', du: 'duration', url: 'fileUrl', tx: 'text', alt: 'alternateUrl' });
const QUESTION = rename({ q: 'question', o: 'options', a: 'correctOption' });
const CAPSTONE = rename({ id: 'capstoneCode', e: 'icon', t: 'title', mods: 'moduleNumbers', out: 'outcomes' });
// salary ranges: the portal's [job role, from, to] (lakhs a year) ↔ { jobRole, minLakhs, maxLakhs }
const salaryToDb = (x) => (Array.isArray(x) && x.length === 3 ? { jobRole: x[0], minLakhs: x[1], maxLakhs: x[2] } : x);
const salaryToApi = (x) => (x && typeof x === 'object' && !Array.isArray(x) && 'jobRole' in x ? [x.jobRole, x.minLakhs, x.maxLakhs] : x);

// job listings (999999) and hackathons (999998) keep their own shape
const isSpecial = (data) => !!(data && typeof data === 'object' && (data.kind === 'jobs' || data.kind === 'hackathons'));

function keys(obj, map, children = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const name = map[k] || k;
    const child = children[k];
    out[name] = child && Array.isArray(v) ? v.map(child) : v;
  }
  return out;
}

function courseTo(dir, data) {
  const D = dir;
  const question = (q) => keys(q, QUESTION[D]);
  const lesson = (l) => keys(l, LESSON[D]);
  const mod = (m) => keys(m, MODULE[D], { [D === 'toDb' ? 'ls' : 'lessons']: lesson, [D === 'toDb' ? 'qs' : 'quiz']: question });
  const cap = (c) => keys(c, CAPSTONE[D]);
  return keys(data, COURSE[D], {
    [D === 'toDb' ? 'cur' : 'curriculum']: mod, [D === 'toDb' ? 'caps' : 'capstoneProjects']: cap,
    [D === 'toDb' ? 'sal' : 'salaryRanges']: D === 'toDb' ? salaryToDb : salaryToApi,
  });
}

export const contentToDb = (data) => (isSpecial(data) ? data : courseTo('toDb', data));
export const contentToApi = (content) => (isSpecial(content) ? content : courseTo('toApi', content));

// Enrolments: the portal keeps { "<course number>": { txn, inv, date, amt, list, cp, pm, done, bill } };
// MongoDB keeps a list [{ courseNumber, transactionId, invoiceNumber, … }].
const ENROLMENT = rename({
  txn: 'transactionId', inv: 'invoiceNumber', date: 'enrolledOn', amt: 'amountPaid', list: 'listPrice', cp: 'couponCode',
  pm: 'paymentMethod', done: 'completedLessons', bill: 'billing', t: 'courseTitle',
});
export function enrollmentsToDb(obj) {
  if (Array.isArray(obj)) return obj;
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj).map(([course, e]) => ({ courseNumber: /^\d+$/.test(course) ? +course : course, ...keys(e || {}, ENROLMENT.toDb) }));
}
export function enrollmentsToApi(list) {
  if (!Array.isArray(list)) return list && typeof list === 'object' ? list : {};
  const out = {};
  for (const e of list) {
    if (!e || e.courseNumber == null) continue;
    const { courseNumber, ...rest } = e;
    out[String(courseNumber)] = keys(rest, ENROLMENT.toApi);
  }
  return out;
}
export const enrollmentToDb = (courseNumber, e) => enrollmentsToDb({ [courseNumber]: e })[0];
