// A learner's progress is stored in "learnerProgress" (enrolments, completed lessons and the rest of lmsData); four
// parts of lmsData have their own collection, one document per item, so they are easy to read in MongoDB:
//   learnerQuizResults       lmsData.lessonQuizResults + lessonQuizAttempts    one per quiz         (userId, quizKey)
//   learnerResumes           lmsData.resume                                     one per learner      (userId)
//   learnerJobApplications   lmsData.jobApplications + applicationStatus       one per application  (userId, jobIndex)
//   learnerCertificates      lmsData.certificateDates                           one per course       (userId, courseNumber)
// splitProgress() takes lmsData apart for saving; joinProgress() puts it back together, so the website still gets the
// same learner_state row (models/tables.js) as before. Saving lmsData replaces all four parts of that learner.
// A part with a shape the portal does not use (or an empty one) stays in lmsData as it is.
import { LearnerQuizResult } from './learner-quiz-result.model.js';
import { LearnerResume } from './learner-resume.model.js';
import { LearnerJobApplication } from './learner-job-application.model.js';
import { LearnerCertificate } from './learner-certificate.model.js';
import { linkProgress } from './learner-enrollments.js';

const MODELS = { quiz: LearnerQuizResult, resume: LearnerResume, jobs: LearnerJobApplication, certificates: LearnerCertificate };
// the lmsData fields kept in the part collections
export const PART_FIELDS = ['lessonQuizResults', 'lessonQuizAttempts', 'resume', 'jobApplications', 'applicationStatus', 'certificateDates'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && v._bsontype === undefined;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const filled = (o) => isObj(o) && Object.keys(o).length > 0;
const LINKS = ['_id', 'userId'];
// added by the server (dates, links to the enrolment, quiz questions): kept in MongoDB, never sent back in lmsData
const SERVER_FIELDS = ['createdAt', 'updatedAt', 'enrollmentId', 'moduleId', 'courseId', 'courseTitle', 'moduleTitle', 'totalQuestions', 'questions', 'isShuffled', 'startedAt', 'completedAt'];
const QUIZ_FIELDS = [...LINKS, 'quizKey', 'courseNumber', 'moduleNumber', 'attempts', 'isFinished', 'result', ...SERVER_FIELDS];
const without = (d, keys) => Object.fromEntries(Object.entries(d).filter(([k]) => !keys.includes(k)));
const numberKey = (k) => (/^\d{1,9}$/.test(k) ? +k : k);
// course and module of a quiz key (course6_module2_quiz, and the portal's own m2q / c6_m2q)
function quizPlace(k) {
  let m = /^course(\d+)_module(\d+)_quiz$/.exec(k) || /^c(\d+)_m(\d+)q$/.exec(k);
  if (m) return { courseNumber: +m[1], moduleNumber: +m[2] };
  m = /^m(\d+)q$/.exec(k);
  return m ? { courseNumber: 1, moduleNumber: +m[1] } : {};
}

// lmsData → { rest (what stays in learnerProgress.lmsData), parts: { quiz, resume, jobs, certificates } } (no userId yet)
export function splitProgress(lmsData) {
  const parts = { quiz: [], resume: [], jobs: [], certificates: [] };
  if (!isObj(lmsData)) return { rest: lmsData, parts };
  const rest = { ...lmsData };

  const R = lmsData.lessonQuizResults, A = lmsData.lessonQuizAttempts;
  if ((R === undefined || isObj(R)) && (A === undefined || isObj(A)) && (filled(R) || filled(A))) {
    const keys = [...new Set([...Object.keys(R || {}), ...Object.keys(A || {})])];
    for (const k of keys) {
      const d = { quizKey: k, ...quizPlace(k), isFinished: !!R && has(R, k) };
      if (d.isFinished) {
        const r = R[k];
        // a result is kept as its own fields (score, answers); anything unusual as "result"
        if (isObj(r) && !Object.keys(r).some((x) => QUIZ_FIELDS.includes(x))) Object.assign(d, r); else d.result = r;
      }
      if (A && has(A, k)) d.attempts = A[k];
      parts.quiz.push(d);
    }
    delete rest.lessonQuizResults; delete rest.lessonQuizAttempts;
  }

  const cv = lmsData.resume;
  if (filled(cv) && !Object.keys(cv).some((x) => LINKS.includes(x))) { parts.resume.push({ ...cv }); delete rest.resume; }

  const J = lmsData.jobApplications, S = lmsData.applicationStatus;
  if (Array.isArray(J) && J.every(plain) && (S === undefined || (isObj(S) && Object.values(S).every(plain))) && (J.length || filled(S))) {
    const done = new Set();
    J.forEach((j, i) => {
      const d = { jobIndex: j, applicationNumber: i + 1, isApplied: true };
      if (S && has(S, String(j))) { d.status = S[String(j)]; done.add(String(j)); }
      parts.jobs.push(d);
    });
    for (const k of Object.keys(S || {})) if (!done.has(k)) parts.jobs.push({ jobIndex: numberKey(k), isApplied: false, status: S[k] });
    delete rest.jobApplications; delete rest.applicationStatus;
  }

  const C = lmsData.certificateDates;
  if (filled(C)) {
    for (const [k, v] of Object.entries(C)) parts.certificates.push({ courseNumber: numberKey(k), issuedOn: v });
    delete rest.certificateDates;
  }
  return { rest, parts };
}

// learnerProgress.lmsData + the learner's parts → the whole lmsData again
export function joinProgress(lmsData, parts) {
  const any = Object.values(parts).some((l) => l.length);
  if (!any) return lmsData;
  const out = isObj(lmsData) ? { ...lmsData } : {};
  if (parts.quiz.length) {
    const R = {}, A = {};
    for (const q of parts.quiz) {
      if (q.isFinished) R[q.quizKey] = has(q, 'result') ? q.result : without(q, QUIZ_FIELDS);
      if (has(q, 'attempts')) A[q.quizKey] = q.attempts;
    }
    if (Object.keys(R).length) out.lessonQuizResults = R;
    if (Object.keys(A).length) out.lessonQuizAttempts = A;
  }
  if (parts.resume.length) out.resume = without(parts.resume[0], [...LINKS, 'createdAt', 'updatedAt']);
  if (parts.jobs.length) {
    const S = {};
    out.jobApplications = parts.jobs.filter((j) => j.isApplied !== false).sort((a, b) => a.applicationNumber - b.applicationNumber).map((j) => j.jobIndex);
    for (const j of parts.jobs) if (has(j, 'status')) S[String(j.jobIndex)] = j.status;
    if (Object.keys(S).length) out.applicationStatus = S;
  }
  if (parts.certificates.length) out.certificateDates = Object.fromEntries(parts.certificates.map((c) => [String(c.courseNumber), c.issuedOn]));
  return out;
}

// the same item in an old and a new save (its createdAt, and updatedAt when nothing changed, are kept)
const KEY = { quiz: (d) => d.quizKey, resume: () => 'resume', jobs: (d) => String(d.jobIndex) + ':' + (d.isApplied !== false), certificates: (d) => String(d.courseNumber) };
const isObj2 = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && v._bsontype === undefined;
const stable = (v) => (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
  : isObj2(v) ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}' : JSON.stringify(v));
const content = (d) => without(d, ['_id', 'userId', ...SERVER_FIELDS]);
// replace the parts of one learner (all four, or only the kinds given), then link them to the enrolments
export async function saveProgressParts(userId, parts, kinds = Object.keys(MODELS)) {
  const now = new Date();
  for (const k of kinds) {
    const old = new Map((await MODELS[k].collection.find({ userId }).toArray()).map((d) => [KEY[k](d), d]));
    const docs = parts[k].map((d) => {
      const was = old.get(KEY[k](d));
      old.delete(KEY[k](d)); // an item listed twice: only the first keeps the old document
      const same = was && stable(content(was)) === stable(content(d));
      const kept = was ? Object.fromEntries(SERVER_FIELDS.filter((f) => was[f] !== undefined).map((f) => [f, was[f]])) : {};
      // the same item keeps its _id (links and bookmarks to it stay right)
      return { ...(was ? { _id: was._id } : {}), userId, ...kept, ...d, createdAt: (was && was.createdAt) || now, updatedAt: same ? was.updatedAt || now : now };
    });
    await MODELS[k].collection.deleteMany({ userId });
    if (docs.length) await MODELS[k].collection.insertMany(docs, { ordered: true });
  }
  await linkProgress(userId);
}
export async function removeProgressParts(userIds, kinds = Object.keys(MODELS)) {
  const ids = userIds.filter((x) => x != null);
  if (ids.length) await Promise.all(kinds.map((k) => MODELS[k].collection.deleteMany({ userId: { $in: ids } })));
}
// learnerProgress documents → the same documents with the parts put back into lmsData
export async function withProgressParts(docs) {
  const ids = docs.map((d) => d.userId).filter((x) => x != null);
  if (!ids.length) return docs;
  const got = {};
  await Promise.all(Object.entries(MODELS).map(async ([k, M]) => {
    got[k] = new Map();
    for (const x of await M.collection.find({ userId: { $in: ids } }).sort({ _id: 1 }).toArray()) {
      const id = String(x.userId);
      if (got[k].has(id)) got[k].get(id).push(x); else got[k].set(id, [x]);
    }
  }));
  return docs.map((d) => {
    const id = String(d.userId), parts = Object.fromEntries(Object.keys(MODELS).map((k) => [k, got[k].get(id) || []]));
    const lmsData = joinProgress(d.lmsData, parts);
    return lmsData === d.lmsData ? d : { ...d, lmsData };
  });
}
// the four part collections of the learners whose lmsData still has those fields → moved out (npm run setup); how many
export async function moveProgressParts(Model) {
  let n = 0;
  for (const d of await Model.collection.find({ $or: PART_FIELDS.map((f) => ({ ['lmsData.' + f]: { $exists: true } })) }).toArray()) {
    if (d.userId == null) continue;
    const { rest, parts } = splitProgress(d.lmsData);
    const kinds = Object.keys(parts).filter((k) => parts[k].length);
    if (!kinds.length) continue; // only empty or unusual fields: left as they are
    await saveProgressParts(d.userId, parts, kinds); // parts already moved before (other kinds) stay
    await Model.collection.updateOne({ _id: d._id }, { $set: { lmsData: rest } });
    n++;
  }
  return n;
}
