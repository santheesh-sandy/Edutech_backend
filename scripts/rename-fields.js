// Data saved before 12 December 2026 → the full names the API and MongoDB use now. Part of `npm run setup`; safe to run
// again (a document that already has the new names is not touched). The portal's own short names: portal/public/api-names.js
//   courses        program.modules[].desc → description; the hackathon row (999998): kind, list → listType, hackathons
//   websiteSearchEntries  desc → description
//                  iv, mat, ov, biz … and the modules' ev, shq, pmk … → introVideoUrl, courseMaterials … (COURSE_NAMES, MODULE_NAMES)
//   users          extraDetails removed; sign-up answers in it fill empty fields of the learner's profile
//   learnerProgress  lmsData: lq, apps, cds … → lessonQuizResults, jobApplications, certificateDates …
//                    quiz keys in lessonQuizResults / lessonQuizAttempts: m3q, c6_m2q → course1_module3_quiz, course6_module2_quiz
//   ccavenuePayments   created_at, decided_at, billing.zip / co / gstin → createdAt, completedAt, pinCode / companyName / gstNumber
import { isDeepStrictEqual } from 'node:util';
import { Course, CourseModule, SearchEntry, User, LearnerProfile, LearnerProgress, OnlinePayment } from '../src/models/index.js';

const isObject = (v) => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
// rename({ old: 'new' }, { old: change for its value }) → a function that gives a copy of an object with the new names
const rename = (names, inner = {}) => (o) => (isObject(o)
  ? Object.fromEntries(Object.entries(o).map(([k, v]) => [Object.hasOwn(names, k) ? names[k] : k, Object.hasOwn(inner, k) ? inner[k](v) : v])) : o);
const each = (f) => (v) => (Array.isArray(v) ? v.map(f) : v);
// the portal's quiz ids → full names (the same rule as quizKey in portal/public/api-names.js)
export function quizKey(k) {
  let m = /^m(\d+)q$/.exec(k); if (m) return `course1_module${m[1]}_quiz`;
  m = /^c(\d+)_m(\d+)q$/.exec(k); return m && m[1] !== '1' ? `course${m[1]}_module${m[2]}_quiz` : k;
}
const byQuiz = (f = (x) => x) => (v) => (isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [quizKey(k), f(x)])) : v);

const resume = rename({
  nm: 'fullName', role: 'targetRole', em: 'email', ph: 'phone', loc: 'location', ln: 'profileLink', sum: 'summary', sk: 'skills', pr: 'projects',
  ex: 'experience', ed: 'education', ed2: 'educationOld', ce: 'certifications', la: 'languages',
});
const quizResult = rename({ s: 'score', a: 'answers' });
const lmsData = rename({
  apps: 'jobApplications', appSt: 'applicationStatus', posts: 'alumniPosts', task: 'practicalTask', prep: 'interviewPreparation', cds: 'certificateDates',
  cd: 'certificateDate', joined: 'hasJoinedAlumni', lq: 'lessonQuizResults', lqt: 'lessonQuizAttempts', mcq: 'finalQuizResult',
}, {
  resume, lq: byQuiz(quizResult), lessonQuizResults: byQuiz(quizResult), lqt: byQuiz(), lessonQuizAttempts: byQuiz(), mcq: quizResult, posts: each(rename({ n: 'name', t: 'text', d: 'postedOn' })), task: rename({ st: 'status', d: 'submittedOn', url: 'fileUrl' }),
});
const profile = rename({
  full_name: 'fullName', avatar: 'profilePhoto', situation: 'currentSituation', goal: 'careerGoal', hours_per_week: 'hoursPerWeek',
  resume_path: 'resumeFilePath', resume_name: 'resumeFileName', resume_fields: 'resumeDetails',
}, { resume_fields: resume });
const accountDetails = rename({ pf: 'profile', cv: 'resume', avatar_url: 'photoUrl' }, { pf: profile, cv: rename({ at: 'uploadedAt', f: 'resumeDetails' }, { f: resume }) });
const order = rename({ created_at: 'createdAt', decided_at: 'completedAt' }, { billing: rename({ zip: 'pinCode', pin: 'pinCode', addr: 'address', co: 'companyName', gstin: 'gstNumber' }) });
const hackathonRow = rename({ kind: 'listType', list: 'hackathons' }, {
  list: each(rename({ t: 'title', d: 'date', team: 'teamSize', prize: 'prizes', link: 'registrationLink', sample: 'isSample' })),
});

// put the documents that change back under the same _id; returns how many
async function convert(Model, filter, change) {
  let n = 0;
  for (const d of await Model.collection.find(filter).toArray()) {
    const next = change(d);
    if (isDeepStrictEqual(d, next)) continue;
    await Model.collection.replaceOne({ _id: d._id }, next);
    n++;
  }
  return n;
}

// sign-in accounts keep only sign-in data
async function removeExtraDetails() {
  let n = 0;
  for (const u of await User.collection.find({ extraDetails: { $exists: true } }).toArray()) {
    const { profile: p = {}, resume: cv = {} } = accountDetails(u.extraDetails) || {};
    const saved = (await LearnerProfile.collection.findOne({ userId: u._id })) || {};
    const old = { currentSituation: p?.currentSituation, careerGoal: p?.careerGoal, hoursPerWeek: p?.hoursPerWeek, education: p?.education, resumeFileName: cv?.name, resumeDetails: cv?.resumeDetails };
    const fill = Object.fromEntries(Object.entries(old).filter(([k, v]) => v != null && v !== '' && saved[k] == null));
    if (Object.keys(fill).length) await LearnerProfile.collection.updateOne({ userId: u._id }, { $set: fill, $setOnInsert: { email: u.email } }, { upsert: true });
    await User.collection.updateOne({ _id: u._id }, { $unset: { extraDetails: '' } });
    n++;
  }
  return n;
}

// Admin → Courses: the names in portal/public/api-names.js (which still reads the old ones)
export const COURSE_NAMES = {
  iv: 'introVideoUrl', mat: 'courseMaterials', mv: 'moduleExplanationVideos', ov: 'introduction', biz: 'businessUse', tech: 'toolsCovered', why: 'industryRelevance',
  apps: 'applicationAreas', plc: 'placementSupport', rm: 'isRemoved', rmHid: 'wasHiddenBeforeRemoval',
};
export const MODULE_NAMES = {
  exercise: 'explanation', ev: 'explanationVideoUrl', evt: 'explanationVideoTitle', evd: 'explanationVideoDuration', evid: 'explanationVideoCode', qid: 'quizCode',
  pmk: 'passMarkPercent', shq: 'shuffleQuestions', sho: 'shuffleOptions',
};
export async function renameCourseFields({ apply = true, log = () => {} } = {}) {
  let n = 0;
  for (const [M, names] of [[Course, COURSE_NAMES], [CourseModule, MODULE_NAMES]]) {
    for (const [from, to] of Object.entries(names)) {
      const old = { [from]: { $exists: true } }, c = await M.collection.countDocuments(old);
      if (!c) continue;
      n += c; log(`rename   ${M.collection.collectionName}.${from} → ${to} (${c})`);
      if (!apply) continue;
      await M.collection.updateMany({ ...old, [to]: { $exists: false } }, { $rename: { [from]: to } });
      await M.collection.updateMany(old, { $unset: { [from]: '' } }); // saved with the new name already: that one counts
    }
  }
  return n;
}

export async function renameFields() {
  const r = await SearchEntry.collection.updateMany({ desc: { $exists: true } }, { $rename: { desc: 'description' } });
  return {
    coursePages: await convert(Course, { 'program.modules.desc': { $exists: true } }, (c) => ({ ...c, program: { ...c.program, modules: c.program.modules.map(rename({ desc: 'description' })) } })),
    hackathonRow: await convert(Course, { courseNumber: 999998, kind: 'hackathons' }, hackathonRow),
    courseFields: await renameCourseFields(),
    websiteSearchEntries: r.modifiedCount,
    accounts: await removeExtraDetails(),
    learnerProgress: await convert(LearnerProgress, {}, (p) => ({ ...p, lmsData: lmsData(p.lmsData) })),
    ccavenuePayments: await convert(OnlinePayment, {}, order),
  };
}
