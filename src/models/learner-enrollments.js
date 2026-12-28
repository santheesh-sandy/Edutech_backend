// Enrolments and everything linked to them, one document per item so each is easy to check in MongoDB:
//   learnerEnrollments      one per learner per course     _id = enrollmentId; payment details, completedLessons, progress
//   learnerModuleProgress   one per module of an enrolment  lessons done / total, module test passed, progressPercent
//   learnerQuizResults      one per module test             + enrollmentId, moduleId and each question with the answer
//   learnerCertificates     one per course certificate      + enrollmentId, courseId, startedAt, completedAt
// The website still reads and saves the same learner_state.enrollments list (models/tables.js): enrollmentsOf() builds
// it from learnerEnrollments, saveEnrollments() stores it. Module progress, quiz questions and certificate dates are
// worked out by the server (linkProgress) whenever an enrolment or a quiz result changes.
// Enrolments not moved yet (still in learnerProgress.enrollments, before `npm run setup`) are read from there.
import { LearnerEnrollment } from './learner-enrollment.model.js';
import { LearnerModuleProgress } from './learner-module-progress.model.js';
import { LearnerProgress } from './learner-progress.model.js';
import { LearnerQuizResult } from './learner-quiz-result.model.js';
import { LearnerCertificate } from './learner-certificate.model.js';
import { Course } from './course.model.js';
import { CourseModule } from './course-module.model.js';
import { CourseLesson } from './course-lesson.model.js';
import { CourseQuizQuestion } from './course-quiz-question.model.js';
import { BuiltInQuizQuestion } from './built-in-quiz-question.model.js';
import { User } from './user.model.js';
import { toFlat, fromFlat, withoutFlat } from './flat-fields.js';
import { quizOrder, savedOrder, portalQuizId } from './quiz-order.js';

// fields the server adds: never sent to the website as part of an enrolment
export const ENROLLMENT_META = ['_id', 'userId', 'courseId', 'courseTitle', 'status', 'progressPercent', 'startedAt', 'completedAt', 'createdAt', 'updatedAt'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && v._bsontype === undefined;
const stable = (v) => (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
  : isObj(v) ? '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'
    : v instanceof Date ? JSON.stringify(v.toISOString()) : JSON.stringify(v === undefined ? null : v));
const without = (d, keys) => Object.fromEntries(Object.entries(d).filter(([k]) => !keys.includes(k)));
const idText = (v) => String(v);
// "13/12/2026" (as the portal shows it) or an ISO date → Date
function dateOf(v) {
  if (v instanceof Date) return isNaN(v) ? null : v;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v || '').trim());
  const d = m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : v ? new Date(v) : null;
  return d && !isNaN(d) ? d : null;
}

// saved before dates were kept: createdAt from the document's own id (the time it was made)
const madeAt = (d) => (d.createdAt ? {} : { createdAt: d._id && d._id.getTimestamp ? d._id.getTimestamp() : new Date() });

/* ---------- read ---------- */
// (the billing address is flat in MongoDB: billingName, billingCity …)
export const toApiEnrollment = (d) => {
  const billing = fromFlat('billing', d);
  return { ...withoutFlat('billing', without(d, ENROLLMENT_META)), ...(Object.keys(billing).length ? { billing } : {}) };
};
const toStored = (e) => ({ ...withoutFlat('billing', e), ...toFlat('billing', fromFlat('billing', e)) });

// userIds → Map(userId text → [enrolment as the website knows it])
export async function enrollmentsOf(userIds) {
  const ids = userIds.filter((x) => x != null), out = new Map();
  if (!ids.length) return out;
  for (const d of await LearnerEnrollment.collection.find({ userId: { $in: ids } }).sort({ startedAt: 1, _id: 1 }).toArray()) {
    const k = idText(d.userId);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(toApiEnrollment(d));
  }
  // not moved yet: the old list in learnerProgress
  const left = ids.filter((x) => !out.has(idText(x)));
  if (left.length) {
    for (const p of await LearnerProgress.collection.find({ userId: { $in: left }, 'enrollments.0': { $exists: true } }, { projection: { userId: 1, enrollments: 1 } }).toArray()) {
      out.set(idText(p.userId), p.enrollments.filter((e) => e && e.courseNumber != null));
    }
  }
  return out;
}
export async function enrollmentListOf(userId) {
  return (await enrollmentsOf([userId])).get(idText(userId)) || [];
}
// the stored documents of one learner (with courseTitle, progress …), or the old list when not moved yet
export async function enrollmentDocsOf(userId) {
  if (userId == null) return [];
  const docs = await LearnerEnrollment.collection.find({ userId }).sort({ startedAt: 1, _id: 1 }).toArray();
  if (docs.length) return docs;
  const p = await LearnerProgress.collection.findOne({ userId }, { projection: { enrollments: 1 } });
  return ((p && p.enrollments) || []).filter((e) => e && e.courseNumber != null);
}
export async function hasEnrollment(userId, courseNumber) {
  if (userId == null) return false;
  return !!((await LearnerEnrollment.exists({ userId, courseNumber })) || (await LearnerProgress.exists({ userId, 'enrollments.courseNumber': courseNumber })));
}
// learnerProgress documents → with .enrollments filled from learnerEnrollments
export async function withEnrollments(docs) {
  const got = await enrollmentsOf(docs.map((d) => d.userId));
  return docs.map((d) => ({ ...d, enrollments: got.get(idText(d.userId)) || [] }));
}

/* ---------- save ---------- */
// the whole list of one learner (as learner_state.enrollments): new courses added, changed ones updated, missing ones removed
export async function saveEnrollments(userId, list) {
  if (userId == null) return;
  const wanted = new Map();
  for (const e of Array.isArray(list) ? list : []) if (isObj(e) && Number.isInteger(+e.courseNumber)) wanted.set(+e.courseNumber, { ...without(e, ENROLLMENT_META), courseNumber: +e.courseNumber });
  const old = await LearnerEnrollment.collection.find({ userId }).toArray();
  const gone = old.filter((d) => !wanted.has(d.courseNumber)).map((d) => d._id);
  if (gone.length) await removeEnrollmentIds(gone);
  for (const e of wanted.values()) await putEnrollment(userId, e, old.find((d) => d.courseNumber === e.courseNumber));
  // moved: the old list in learnerProgress is no longer used
  await LearnerProgress.collection.updateOne({ userId, enrollments: { $exists: true } }, { $unset: { enrollments: '' } });
  await linkProgress(userId);
}
// one course (a paid CCAvenue order): replaces that course's enrolment, keeps the others
export async function addEnrollment(userId, e) {
  const list = (await enrollmentListOf(userId)).filter((x) => x.courseNumber !== +e.courseNumber);
  await saveEnrollments(userId, [...list, e]);
  // the website reads the courses with this record: without it a new learner's dashboard shows no course
  await LearnerProgress.collection.updateOne({ userId }, { $set: { updatedAt: new Date() }, $setOnInsert: { lmsData: {} } }, { upsert: true });
}
async function putEnrollment(userId, e, old) {
  const now = new Date();
  const course = await Course.collection.findOne({ courseNumber: e.courseNumber }, { projection: { _id: 1, title: 1 } });
  const extra = { courseId: course ? course._id : null, courseTitle: e.courseTitle || (course && course.title) || null };
  if (!old) {
    const startedAt = dateOf(e.enrolledOn) || now;
    await LearnerEnrollment.collection.insertOne({ userId, ...toStored(e), ...extra, status: 'active', progressPercent: 0, startedAt, completedAt: null, createdAt: now, updatedAt: now });
    return;
  }
  // unchanged: nothing written (updatedAt shows the last real change)
  if (stable(toApiEnrollment(old)) === stable(without(e, ENROLLMENT_META)) && idText(old.courseId) === idText(extra.courseId)) return;
  await LearnerEnrollment.collection.replaceOne({ _id: old._id }, {
    userId, ...toStored(e), ...extra, status: old.status || 'active', progressPercent: old.progressPercent || 0,
    startedAt: old.startedAt || dateOf(e.enrolledOn) || old.createdAt || now, completedAt: old.completedAt || null,
    createdAt: old.createdAt || now, updatedAt: now,
  });
}
async function removeEnrollmentIds(ids) {
  await Promise.all([
    LearnerEnrollment.collection.deleteMany({ _id: { $in: ids } }),
    LearnerModuleProgress.collection.deleteMany({ enrollmentId: { $in: ids } }),
    LearnerQuizResult.collection.updateMany({ enrollmentId: { $in: ids } }, { $unset: { enrollmentId: '' } }),
    LearnerCertificate.collection.updateMany({ enrollmentId: { $in: ids } }, { $unset: { enrollmentId: '' } }),
  ]);
}
// a learner deleted (all of their enrolments and module progress)
export async function removeEnrollments(userIds) {
  const ids = userIds.filter((x) => x != null);
  if (!ids.length) return;
  await Promise.all([LearnerEnrollment.collection.deleteMany({ userId: { $in: ids } }), LearnerModuleProgress.collection.deleteMany({ userId: { $in: ids } })]);
}

/* ---------- worked out by the server ---------- */
// module progress, enrolment progress / completion, and the links of quiz results and certificates, for one learner
export async function linkProgress(userId) {
  const enrollments = await LearnerEnrollment.collection.find({ userId }).toArray();
  const byCourse = new Map(enrollments.map((e) => [e.courseNumber, e]));
  const nums = [...byCourse.keys()];
  const modules = nums.length ? await CourseModule.collection.find({ courseNumber: { $in: nums } }).sort({ courseNumber: 1, moduleNumber: 1 }).toArray() : [];
  const quizzes = await LearnerQuizResult.collection.find({ userId }).toArray();
  const certs = await LearnerCertificate.collection.find({ userId }).toArray();
  const allModules = [...new Set([...nums, ...quizzes.map((q) => q.courseNumber), ...certs.map((c) => +c.courseNumber)].filter(Number.isInteger))];
  // a quiz key names the module by its code (course6_module2_quiz = c6_m2q = module code m2); by position when there is no code
  const moduleOf = new Map();
  for (const m of allModules.length ? await CourseModule.collection.find({ courseNumber: { $in: allModules } }).sort({ moduleNumber: -1 }).toArray() : []) {
    moduleOf.set(m.courseNumber + ':' + m.moduleNumber, m);
  }
  for (const m of moduleOf.size ? [...moduleOf.values()] : []) { const c = /^m(\d+)$/.exec(m.moduleCode || ''); if (c) moduleOf.set(m.courseNumber + ':' + c[1], m); }
  // the lesson codes of each module (m1s1, m1v2 …): a lesson is done when its code is in completedLessons
  const lessonsOf = new Map();
  if (modules.length) {
    for (const l of await CourseLesson.collection.find({ moduleId: { $in: modules.map((m) => m._id) } }, { projection: { moduleId: 1, lessonCode: 1 } }).toArray()) {
      const k = idText(l.moduleId); if (!lessonsOf.has(k)) lessonsOf.set(k, []); lessonsOf.get(k).push(l.lessonCode == null ? null : String(l.lessonCode));
    }
  }
  const now = new Date();

  // modules of each enrolment
  for (const e of enrollments) {
    // lesson ids as the portal saves them: m1s1 / m1q (course 1) or c6_m1s1 / c6_m1q (the other courses)
    const done = new Set((e.completedLessons || []).map((x) => String(x).replace(/^c\d+_/, '')));
    const mine = modules.filter((m) => m.courseNumber === e.courseNumber);
    const old = new Map((await LearnerModuleProgress.collection.find({ enrollmentId: e._id }).toArray()).map((d) => [d.moduleNumber, d]));
    const percents = [];
    for (const m of mine) {
      const k = m.moduleNumber, code = m.moduleCode || 'm' + k, quizId = code + 'q', re = new RegExp('^' + code.replace(/\W/g, '') + '(?!\\d)');
      const hasQuiz = (m.quizQuestionCount || 0) > 0;
      const codes = lessonsOf.get(idText(m._id));
      const total = codes ? codes.length : Number.isInteger(m.lessonCount) ? m.lessonCount : 0;
      // lessons with a code: counted by code; otherwise by the module's prefix (m3s1, m3v2 …)
      const lessonsDone = codes && codes.every(Boolean) ? codes.filter((c) => done.has(c)).length
        : Math.min(total, [...done].filter((x) => re.test(x) && x !== quizId && !/ev$/.test(x)).length);
      const quizPassed = done.has(quizId);
      const items = total + (hasQuiz ? 1 : 0);
      const progressPercent = quizPassed ? 100 : items ? Math.round(((lessonsDone + (quizPassed ? 1 : 0)) / items) * 100) : 0;
      percents.push(progressPercent);
      const doc = { userId, enrollmentId: e._id, courseNumber: e.courseNumber, moduleId: m._id, moduleNumber: k, moduleTitle: m.title || '', lessonsDone, lessonsTotal: total, hasQuiz, quizPassed, progressPercent };
      const was = old.get(k);
      if (!was) await LearnerModuleProgress.collection.insertOne({ ...doc, createdAt: now, updatedAt: now });
      else if (stable(without(was, ['_id', 'createdAt', 'updatedAt'])) !== stable(doc)) await LearnerModuleProgress.collection.updateOne({ _id: was._id }, { $set: { ...doc, updatedAt: now } });
      old.delete(k);
    }
    if (old.size) await LearnerModuleProgress.collection.deleteMany({ _id: { $in: [...old.values()].map((d) => d._id) } });
    // the enrolment: overall progress, completed when every module is done (or the certificate was given)
    const cert = certs.find((c) => +c.courseNumber === e.courseNumber);
    const progressPercent = percents.length ? Math.round(percents.reduce((a, b) => a + b, 0) / percents.length) : e.progressPercent || 0;
    const complete = (percents.length && percents.every((p) => p === 100)) || !!cert;
    const completedAt = complete ? e.completedAt || dateOf(cert && cert.issuedOn) || now : null;
    const set = { progressPercent: cert ? 100 : progressPercent, status: complete ? 'completed' : 'active', completedAt };
    if (stable(set) !== stable({ progressPercent: e.progressPercent, status: e.status, completedAt: e.completedAt || null })) await LearnerEnrollment.collection.updateOne({ _id: e._id }, { $set: { ...set, updatedAt: now } });
  }

  // quiz results: their enrolment, module and each question (in its own order) with the answer picked
  const questionsOf = new Map();
  let email;
  for (const q of quizzes) {
    const m = moduleOf.get(q.courseNumber + ':' + q.moduleNumber), e = byCourse.get(q.courseNumber);
    const set = { enrollmentId: e ? e._id : null, moduleId: m ? m._id : null };
    // the questions: the module's own (Admin → Courses), else a test written in the portal's code (course 1)
    const key = m ? 'm:' + idText(m._id) : 'b:' + q.quizKey;
    if (!questionsOf.has(key)) {
      let list = m ? await CourseQuizQuestion.collection.find({ moduleId: m._id }).sort({ questionNumber: 1 }).toArray() : [];
      if (!list.length) list = await BuiltInQuizQuestion.collection.find({ quizKey: q.quizKey }).sort({ questionNumber: 1 }).toArray();
      questionsOf.set(key, list);
    }
    const qs = questionsOf.get(key);
    set.moduleTitle = (m && m.title) || (qs[0] && qs[0].moduleTitle) || null;
    if (Array.isArray(q.answers) && qs.length) {
      const opts = { shq: !!(m && (m.shq || m.shuffleQuestions)), sho: !!(m && (m.sho || m.shuffleOptions)) };
      if ((opts.shq || opts.sho) && email === undefined) email = ((await User.collection.findOne({ _id: userId }, { projection: { email: 1 } })) || {}).email || null;
      // the order the learner saw: saved with the result, else worked out as the portal does (same learner, same test)
      const order = savedOrder(q.shownOrder, qs) || (email ? quizOrder(email, portalQuizId(q.quizKey), qs, opts) : null);
      const shuffled = opts.shq || opts.sho || !!q.shownOrder;
      set.totalQuestions = qs.length;
      set.isShuffled = shuffled;
      const picks = new Map(); // original question index → original option index picked
      q.answers.forEach((ans, shown) => {
        const qi = order ? order.questionOrder[shown] : shown;
        if (qi == null) return;
        picks.set(qi, ans == null ? null : order ? order.optionOrder[shown][ans] ?? null : ans);
      });
      set.questions = qs.map((x, i) => {
        const row = { questionNumber: x.questionNumber ?? i + 1, question: x.question || '', options: x.options || [] };
        if (shuffled && !order) return { ...row, chosenOption: null }; // order unknown: the pick cannot be matched
        const picked = picks.has(i) ? picks.get(i) : null;
        return { ...row, chosenOption: picked, chosenAnswer: picked != null ? (x.options || [])[picked] ?? null : null,
          correctOption: x.correctOption ?? null, correctAnswer: x.correctOption != null ? (x.options || [])[x.correctOption] ?? null : null,
          isCorrect: picked != null && picked === x.correctOption };
      });
    }
    const before = Object.fromEntries(Object.keys(set).map((k) => [k, q[k] ?? null]));
    if (stable(before) !== stable(set)) await LearnerQuizResult.collection.updateOne({ _id: q._id }, { $set: { ...set, ...madeAt(q), updatedAt: now } });
  }

  // certificates: their enrolment, course, when the course was started and completed
  for (const c of certs) {
    const e = byCourse.get(+c.courseNumber);
    const course = e ? { _id: e.courseId, title: e.courseTitle } : await Course.collection.findOne({ courseNumber: +c.courseNumber }, { projection: { _id: 1, title: 1 } });
    const set = { enrollmentId: e ? e._id : null, courseId: course ? course._id || null : null, courseTitle: (course && course.title) || null,
      startedAt: e ? e.startedAt || null : null, completedAt: dateOf(c.issuedOn) };
    const before = { enrollmentId: c.enrollmentId || null, courseId: c.courseId || null, courseTitle: c.courseTitle || null, startedAt: c.startedAt || null, completedAt: c.completedAt || null };
    if (stable(before) !== stable(set)) await LearnerCertificate.collection.updateOne({ _id: c._id }, { $set: { ...set, ...madeAt(c), updatedAt: now } });
  }
}

/* ---------- npm run setup ---------- */
// learnerProgress.enrollments → learnerEnrollments (and links worked out); how many learners
export async function moveEnrollments() {
  let n = 0;
  for (const p of await LearnerProgress.collection.find({ enrollments: { $exists: true } }, { projection: { userId: 1, enrollments: 1 } }).toArray()) {
    if (p.userId == null) continue;
    const list = (p.enrollments || []).filter((e) => e && e.courseNumber != null);
    const had = await LearnerEnrollment.exists({ userId: p.userId });
    // moved before: only courses not there yet are added
    const keep = had ? await enrollmentListOf(p.userId) : [];
    const merged = [...keep, ...list.filter((e) => !keep.some((k) => k.courseNumber === +e.courseNumber))];
    await saveEnrollments(p.userId, merged);
    if (list.length) n++;
  }
  return n;
}
// the learners of one course (after the course was edited in Admin → Courses)
export async function relinkCourse(courseNumber) {
  const ids = new Map();
  for (const M of [LearnerEnrollment, LearnerQuizResult]) for (const id of await M.collection.distinct('userId', { courseNumber: +courseNumber })) if (id != null) ids.set(idText(id), id);
  for (const id of ids.values()) await linkProgress(id);
  return ids.size;
}
// every learner's module progress and links worked out again (after course modules changed, or once after setup)
export async function relinkAll() {
  const ids = new Map();
  for (const M of [LearnerEnrollment, LearnerQuizResult, LearnerCertificate]) for (const id of await M.collection.distinct('userId')) if (id != null) ids.set(idText(id), id);
  for (const id of ids.values()) await linkProgress(id);
  return ids.size;
}
