// Skill assessment → skill report → yearly package, for signed-in learners (learning portal → Dashboard).
//   skillAssessments      each attempt: answers, scores, report (the right answers are checked here, never in the browser)
//   subscriptionPackages  Bronze … Platinum (price, skill credit, how many courses, 1 year), kept in step with STANDARD_PACKAGES
//   learnerSubscriptions  a package bought: pending (Scan QR, waiting for Admin) → active (1 year) → expired
// The full price is paid; buying a package earns its credit, taken off the next other package (package-credit.js).
// A package is paid by Scan QR (Admin → QR payments approves it; the server then starts the year) or CCAvenue
// (payment.service calls activate). The learner picks the package's courses before paying (recommended ones first); they open
// when the payment is confirmed, and any places left are filled later one by one (unlock). Each course becomes an enrolment
// like a paid course, paymentMethod "Package · Gold", until the package's course limit is reached.
import { ApiError } from '../utils/api-error.js';
import { toObjectId, ObjectId } from '../utils/ids.js';
import { availableCredits, creditFor, creditReady, quote, holdCredit, releaseCredit } from './package-credit.js';
import { SkillAssessment, SkillAssessmentScore, SkillAssessmentAnswer, SkillAssessmentAttempt, SubscriptionPackage, STANDARD_PACKAGES, PACKAGE_PRICING_VERSION, PACKAGE_FEATURES, LearnerSubscription, QrPayment, Course, LearnerProgress } from '../models/index.js';
import { PORTAL_COURSE, flagsOff } from '../models/course.model.js';
import { addEnrollment, hasEnrollment } from '../models/learner-enrollments.js';
import { nextInvoiceNumber } from './invoice-number.js';
import { withCoupon } from './coupon-price.js';
import { PROFILE, MIRP_QUESTIONS, MIRP_COURSE, MIRP_PACKAGE, WORK_STYLE, TIPS, AREAS, QUALIFICATIONS, GENDERS, MAX_AREAS, DIFFICULTIES, WEIGHT, LEGACY_COUNT, areaOf, roleOf, parseCode, shown, publicQuestion,
  questionsForBrowser, perAreaFor, startLevel, pickQuestion } from './assessment-questions.js';

export const PACKAGE_COURSE_BASE = 9000000;   // upiQrPayments.courseNumber of a package payment: 9000000 + sortOrder
const DAY = 86400e3;
const levelOf = (p) => (p >= 70 ? 'Advanced' : p >= 40 ? 'Intermediate' : 'Beginner');
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
// the learner's personal details (pre-assessment step 1): checked here, never trusted from the browser as sent
export function personalOf(p = {}) {
  const fullName = clip(p.fullName, 80).replace(/\s+/g, ' '), phone = String(p.phone || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (fullName.length < 2) throw new ApiError(400, 'Please enter your full name.', 'bad_request');
  if (!/^[6-9]\d{9}$/.test(phone)) throw new ApiError(400, 'Please enter a valid 10-digit mobile number.', 'bad_request');
  const city = clip(p.city, 60), state = clip(p.state, 60), institution = clip(p.institution, 120), qualification = clip(p.qualification, 40);
  if (!city) throw new ApiError(400, 'Please enter your city.', 'bad_request');
  if (!QUALIFICATIONS.includes(qualification)) throw new ApiError(400, 'Please choose your highest qualification.', 'bad_request');
  const year = p.passingYear === '' || p.passingYear == null ? null : parseInt(p.passingYear, 10);
  if (year !== null && !(year >= 1970 && year <= new Date().getFullYear() + 6)) throw new ApiError(400, 'Please enter a valid year of passing.', 'bad_request');
  const gender = GENDERS.includes(clip(p.gender, 30)) ? clip(p.gender, 30) : null;
  return { fullName, phone, gender, city, state: state || null, qualification, institution: institution || null, passingYear: year };
}

// portal courses a learner can buy or open now
const onSale = (nums) => Course.find({ courseNumber: { $in: nums }, isDeleted: { $ne: true }, fee: { $gt: 0 }, ...flagsOff('isHidden', 'comingSoon'), ...PORTAL_COURSE }, { courseNumber: 1, title: 1, fee: 1, packageCodes: 1 }).lean();
// a course limited to some packages (packageCodes, e.g. MIRP: silver, gold, platinum) cannot be opened with the others
const inPackage = (c, code) => !c || !Array.isArray(c.packageCodes) || !c.packageCodes.length || c.packageCodes.includes(code);
const onlyIn = (c) => c.packageCodes.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(', ').replace(/, ([^,]*)$/, ' or $1');

export function createSkillPlansService({ auth, config = {} } = {}) {
  /* ---------- skill assessment ---------- */
  async function submit(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    if (body.attemptId) return finish(ctx, body);
    if (body.mirp) return finishMirp(ctx, body);
    if (auth && auth.limit && !(await auth.limit('skills:' + ctx.uid, 20, 3600))) throw new ApiError(429, 'Too many attempts. Please try again later.', 'rate_limited');
    // one time only: the report is kept, the assessment is not taken again
    if (await SkillAssessment.exists({ userId: toObjectId(ctx.uid) })) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
    const personal = personalOf(body.personal || {});
    const profile = {};
    for (const p of PROFILE) {
      const v = clip((body.profile || {})[p.code], 80);
      if (!p.options.includes(v)) throw new ApiError(400, 'Please answer: ' + p.text, 'bad_request');
      profile[p.code] = v;
    }
    const areas = [...new Set((Array.isArray(body.areas) ? body.areas : []).map(String))].filter(areaOf);
    if (!areas.length || areas.length > 3) throw new ApiError(400, 'Choose 1 to 3 skill areas.', 'bad_request');
    const given = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const rated = body.selfRatings && typeof body.selfRatings === 'object' ? body.selfRatings : {};
    const answers = [], scores = [], selfRatings = {};
    for (const area of areas) {
      const a = areaOf(area), rating = Math.min(5, Math.max(1, Math.round(+rated[area] || 1)));
      selfRatings[area] = rating;
      let correct = 0;
      a.questions.slice(0, LEGACY_COUNT).forEach((_, i) => {
        const q = shown(area, i), chosen = Number.isInteger(+given[q.code]) && given[q.code] !== '' && given[q.code] !== null ? +given[q.code] : null;
        const ok = chosen === q.right;
        if (ok) correct++;
        answers.push({ questionCode: q.code, area, chosen, correct: ok });
      });
      const known = Math.round((correct / LEGACY_COUNT) * 100);
      // the score: 80% what was answered right, 20% how the learner rates themself
      const percent = Math.round(known * 0.8 + ((rating - 1) / 4) * 100 * 0.2);
      scores.push({ area, title: a.title, icon: a.icon, correct, total: LEGACY_COUNT, knowledgePercent: known, selfRating: rating, percent, level: levelOf(percent) });
    }
    const overallPercent = Math.round(scores.reduce((s, x) => s + x.percent, 0) / scores.length);
    const recommendedCourses = await recommend(scores);
    const recommendedPackage = await packageFor(recommendedCourses.length);
    // flat documents (no objects inside): the assessment, then one row per area score and one per answer
    const now = new Date(), userId = toObjectId(ctx.uid), email = ctx.email || null;
    const doc = { userId, email, ...personal, stage: profile.stage || null, goal: profile.goal || null, hours: profile.hours || null, mirpInterest: profile.mirpInterest || null, areas,
      overallPercent, overallLevel: levelOf(overallPercent), recommendedCourseNumbers: recommendedCourses.map((c) => c.courseNumber), recommendedPackage, createdAt: now };
    let r;
    try { r = await SkillAssessment.collection.insertOne(doc); } catch (e) {
      if (e && e.code === 11000) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
      throw e;
    }
    const assessmentId = r.insertedId;
    const scoreRows = scores.map((x, i) => ({ assessmentId, userId, email, area: x.area, areaTitle: x.title, position: i + 1, correct: x.correct, total: x.total,
      knowledgePercent: x.knowledgePercent, selfRating: x.selfRating, percent: x.percent, level: x.level, createdAt: now }));
    await SkillAssessmentScore.collection.insertMany(scoreRows);
    await SkillAssessmentAnswer.collection.insertMany(answers.map((a) => ({ assessmentId, userId, area: a.area, questionCode: a.questionCode, chosen: a.chosen, correct: a.correct, createdAt: now })));
    return report({ ...doc, _id: assessmentId }, scoreRows, recommendedCourses);
  }
  // MIRP interested: personal details, the about-you answers and the MIRP questions finish the assessment (no career role,
  // interests, work style or technical round); it suggests the Silver package with the MIRP course only
  async function finishMirp(ctx, body) {
    if (auth && auth.limit && !(await auth.limit('skills:' + ctx.uid, 20, 3600))) throw new ApiError(429, 'Too many attempts. Please try again later.', 'rate_limited');
    const userId = toObjectId(ctx.uid);
    if (await SkillAssessment.exists({ userId })) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
    const personal = personalOf(body.personal || {}), answers = {};
    for (const p of [...PROFILE, ...MIRP_QUESTIONS]) {
      const v = clip((p.code.startsWith('mirp') && p.code !== 'mirpInterest' ? body.mirp : body.profile || {})[p.code], 80);
      if (!p.options.includes(v)) throw new ApiError(400, 'Please answer: ' + p.text, 'bad_request');
      answers[p.code] = v;
    }
    if (answers.mirpInterest !== 'Interested') throw new ApiError(400, 'The MIRP questions are for learners interested in MIRP.', 'bad_request');
    const mirp = (await onSale([MIRP_COURSE]))[0], pkg = await packageCard(MIRP_PACKAGE);
    const reasons = ['You are interested in the Manufacturing Industry Readiness Program (MIRP).'];
    if (pkg) reasons.push(pkg.name + ' is the first package that includes MIRP: 7 modules, 3 practical days at a partner manufacturing facility and placement support with hiring partners.');
    if (answers.mirpPractical !== 'Yes, I can attend') reasons.push('Our team will share the practical-day details (place, travel and stay) before you start.');
    const now = new Date(), email = ctx.email || null;
    const doc = { userId, email, ...personal, ...answers, areas: [], method: 'mirp', interests: [], overallPercent: null, overallLevel: null,
      recommendedCourseNumbers: [MIRP_COURSE], recommendedPackage: pkg ? pkg.packageCode : null, packageReasons: reasons, createdAt: now };
    let r;
    try { r = await SkillAssessment.collection.insertOne(doc); } catch (e) {
      if (e && e.code === 11000) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
      throw e;
    }
    await SkillAssessmentAttempt.deleteMany({ userId, status: 'open' });
    const courses = mirp ? [{ courseNumber: MIRP_COURSE, title: mirp.title, area: null, fee: mirp.fee || null, reason: 'The program you are interested in' }] : [];
    return report({ ...doc, _id: r.insertedId }, [], courses, pkg);
  }
  // courses of the chosen areas that are on sale, weakest area first; a beginner starts with the area's first courses
  // (only courses on sale count: an area whose first courses are coming soon still gets the next ones)
  async function recommend(scores) {
    const found = await onSale([...new Set(scores.flatMap((s) => areaOf(s.area).courses))]);
    const byN = new Map(found.map((c) => [c.courseNumber, c])), seen = new Set();
    const want = [...scores].sort((a, b) => a.percent - b.percent).flatMap((s) => {
      const list = areaOf(s.area).courses.filter((n) => byN.has(n)), n = s.level === 'Beginner' ? 2 : s.level === 'Intermediate' ? 3 : list.length;
      return (s.level === 'Advanced' ? list.slice().reverse() : list).slice(0, n).map((courseNumber) => ({ courseNumber, area: s.area }));
    });
    return want.filter((x) => !seen.has(x.courseNumber) && seen.add(x.courseNumber))
      .slice(0, 8).map((x) => ({ courseNumber: x.courseNumber, title: byN.get(x.courseNumber).title, area: x.area, fee: byN.get(x.courseNumber).fee || null }));
  }
  async function packageFor(n) {
    const list = await packages();
    const fit = list.find((p) => p.courseLimit == null || p.courseLimit >= Math.max(1, n));
    return (fit || list[list.length - 1] || {}).packageCode || null;
  }
  // the report the dashboard shows, put together from the flat documents
  const PERSONAL = ['fullName', 'phone', 'gender', 'city', 'state', 'qualification', 'institution', 'passingYear'];
  const report = (d, scoreRows = [], courses = [], pkg = null) => {
    if (!d) return null;
    const scores = [...scoreRows].sort((a, b) => a.position - b.position).map((x) => ({ area: x.area, title: x.areaTitle, icon: (areaOf(x.area) || {}).icon || '', correct: x.correct, total: x.total,
      knowledgePercent: x.knowledgePercent, selfRating: x.selfRating, percent: x.percent, level: x.level,
      ...(x.targetPercent != null ? { targetPercent: x.targetPercent, gapPercent: x.gapPercent, difficultyReached: x.difficultyReached || null, missedTopics: x.missedTopics || [] } : {}) }));
    const out = { id: String(d._id), createdAt: d.createdAt,
      personal: Object.fromEntries(PERSONAL.map((k) => [k, d[k] ?? null])), profile: { stage: d.stage, goal: d.goal, hours: d.hours, mirpInterest: d.mirpInterest || null }, areas: d.areas,
      scores, overallPercent: d.overallPercent, overallLevel: d.overallLevel, recommendedCourses: courses, recommendedPackage: d.recommendedPackage };
    if (d.method === 'mirp') return { ...out, method: 'mirp', mirp: MIRP_QUESTIONS.map((q) => ({ code: q.code, text: q.text, answer: d[q.code] || null })),
      packageReasons: d.packageReasons || [], suggestedPackage: pkg };
    if (d.method !== 'adaptive') return out;
    const role = roleOf(d.careerRole);
    return { ...out, method: 'adaptive', careerRole: role ? { role: role.role, title: role.title, icon: role.icon } : null,
      interests: (d.interests || []).map((a) => { const x = areaOf(a); return { area: a, title: x ? x.title : a, icon: x ? x.icon : '' }; }),
      workStyle: { learningStyle: d.learningStyle || null, teamStyle: d.teamStyle || null, motivation: d.motivation || null },
      tips: [TIPS[d.learningStyle], TIPS[d.teamStyle]].filter(Boolean), roleReadiness: d.roleReadiness ?? null,
      gaps: scores.filter((x) => x.gapPercent > 0).sort((a, b) => b.gapPercent - a.gapPercent), strengths: scores.filter((x) => x.gapPercent === 0),
      focusTopics: d.focusTopics || [], packageReasons: d.packageReasons || [], suggestedPackage: pkg };
  };
  // recommended course numbers → title and fee as they are now (a hidden or deleted course is left out)
  async function coursesFor(d) {
    // MIRP: always the MIRP course (also an assessment saved before the course was on sale)
    const nums = d.method === 'mirp' ? [MIRP_COURSE] : d.recommendedCourseNumbers || [];
    if (!nums.length) return [];
    const found = await onSale(nums);
    const byN = new Map(found.map((c) => [c.courseNumber, c]));
    const areaFor = (n) => [...(d.areas || []), ...(d.interests || [])].find((a) => (areaOf(a) || { courses: [] }).courses.includes(n)) || null;
    const rows = d.method === 'adaptive' ? await SkillAssessmentScore.find({ assessmentId: d._id }).lean() : [];
    return nums.filter((n) => byN.has(n)).map((n) => {
      const c = { courseNumber: n, title: byN.get(n).title, area: areaFor(n), fee: byN.get(n).fee || null };
      if (d.method === 'mirp') return { ...c, reason: 'The program you are interested in' };
      return d.method === 'adaptive' ? { ...c, reason: reasonFor(c.area, rows, d.interests || []) } : c;
    });
  }
  async function full(d) {
    if (!d) return null;
    const [rows, courses, pkg] = await Promise.all([SkillAssessmentScore.find({ assessmentId: d._id }).lean(), coursesFor(d), d.method === 'adaptive' || d.method === 'mirp' ? packageCard(d.recommendedPackage) : null]);
    return report(d, rows, courses, pkg);
  }
  async function latest(ctx) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const d = await SkillAssessment.findOne({ userId: toObjectId(ctx.uid) }).lean();
    return { report: await full(d) };
  }
  async function questions(ctx) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    return questionsForBrowser();
  }

  /* ---------- the adaptive assessment: start → one question at a time → finish ---------- */
  // the score a career role needs in an area, by the learner's goal (the role's main area needs a little more)
  const TARGET = { 'Get my first job': 70, 'An internship': 60, 'Grow in my current job': 75, 'An industry certificate': 65, 'Learn for a project or business': 55 };
  const targetFor = (goal, position, isRole) => (TARGET[goal] || 65) + (isRole && position === 0 ? 5 : 0);
  const pick = (list, v, n) => { const x = clip(v, n); return list.includes(x) ? x : null; };
  function aboutOf(body) {
    const profile = {};
    for (const p of PROFILE) {
      profile[p.code] = pick(p.options, (body.profile || {})[p.code], 80);
      if (!profile[p.code]) throw new ApiError(400, 'Please answer: ' + p.text, 'bad_request');
    }
    const role = roleOf(clip(body.careerRole, 40));
    if (!role) throw new ApiError(400, 'Please choose the career role you are aiming for.', 'bad_request');
    const interests = [...new Set((Array.isArray(body.interests) ? body.interests : []).map(String))].filter(areaOf);
    if (!interests.length || interests.length > MAX_AREAS) throw new ApiError(400, 'Choose 1 to ' + MAX_AREAS + ' interests.', 'bad_request');
    const style = {};
    for (const q of WORK_STYLE) {
      style[q.code] = pick(q.options, (body.workStyle || {})[q.code], 80);
      if (!style[q.code]) throw new ApiError(400, 'Please answer: ' + q.text, 'bad_request');
    }
    return { profile, role, interests, style };
  }
  // where an attempt stands: which area is being asked and at which difficulty the next question should be
  function nextQuestion(att, rnd) {
    const k = att.right.length, areaIdx = Math.floor(k / att.perArea);
    if (areaIdx >= att.areas.length) return null;
    const area = att.areas[areaIdx], level = levelAfter(att, area);
    return pickQuestion(area, att.served, level, rnd);
  }
  // the difficulty after the area's last answer: a right answer → one harder, a wrong one → one easier
  function levelAfter(att, area) {
    let last = -1;
    att.right.forEach((_, i) => { if (parseCode(att.served[i]).area === area) last = i; });
    if (last < 0) return startLevel(att.selfRatings[att.areas.indexOf(area)] || 1);
    const lv = DIFFICULTIES.indexOf(shown(area, parseCode(att.served[last]).i).difficulty);
    return Math.max(0, Math.min(2, lv + (att.right[last] ? 1 : -1)));
  }
  // what the browser gets: the waiting question (no right answer) and how far along the learner is
  function attemptView(att) {
    const total = att.perArea * att.areas.length, q = att.current ? parseCode(att.current) : null, s = q && shown(q.area, q.i), a = s && areaOf(s.area);
    return { attemptId: String(att._id), areas: att.areas, total, answered: att.right.length, done: !att.current,
      question: s ? { ...publicQuestion(s), number: att.right.length + 1, areaTitle: a.title, areaIcon: a.icon, areaNumber: att.areas.indexOf(s.area) + 1, perArea: att.perArea } : null };
  }
  async function start(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    if (auth && auth.limit && !(await auth.limit('skills:' + ctx.uid, 20, 3600))) throw new ApiError(429, 'Too many attempts. Please try again later.', 'rate_limited');
    const userId = toObjectId(ctx.uid);
    if (await SkillAssessment.exists({ userId })) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
    const personal = personalOf(body.personal || {}), { profile, role, interests, style } = aboutOf(body);
    // the role's areas (most important first); not sure yet → the learner's interests
    const areas = (role.areas.length ? role.areas : interests).slice(0, MAX_AREAS);
    const rated = body.selfRatings && typeof body.selfRatings === 'object' ? body.selfRatings : {};
    const selfRatings = areas.map((a) => Math.min(5, Math.max(1, Math.round(+rated[a] || 1))));
    const now = new Date();
    const att = { userId, email: ctx.email || null, status: 'open', ...personal, ...profile, careerRole: role.role, interests, ...style,
      areas, selfRatings, perArea: perAreaFor(areas.length), served: [], chosen: [], right: [], current: null, createdAt: now, updatedAt: now };
    const first = nextQuestion(att);
    att.served = [first.code]; att.current = first.code;
    // one open attempt per learner: starting again replaces an unfinished one
    await SkillAssessmentAttempt.deleteMany({ userId, status: 'open' });
    const r = await SkillAssessmentAttempt.collection.insertOne(att);
    return attemptView({ ...att, _id: r.insertedId });
  }
  async function openAttempt(ctx, id) {
    const _id = toObjectId(String(id || ''));
    const att = _id && (await SkillAssessmentAttempt.findOne({ _id, userId: toObjectId(ctx.uid), status: 'open' }).lean());
    if (!att) throw new ApiError(404, 'Your assessment session has ended. Please start the technical questions again.', 'no_attempt');
    return att;
  }
  async function answer(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    if (auth && auth.limit && !(await auth.limit('skills-answer:' + ctx.uid, 300, 3600))) throw new ApiError(429, 'Too many attempts. Please try again later.', 'rate_limited');
    const att = await openAttempt(ctx, body.attemptId);
    // a double click or an old screen: nothing changes, the learner gets the question that is waiting
    if (!att.current || String(body.questionCode || '') !== att.current) return attemptView(att);
    const chosen = body.chosen === '' || body.chosen == null ? NaN : Number(body.chosen);
    const q = parseCode(att.current), s = shown(q.area, q.i);
    if (!Number.isInteger(chosen) || chosen < 0 || chosen >= s.options.length) throw new ApiError(400, 'Choose an answer to continue.', 'bad_request');
    const next = { ...att, chosen: [...att.chosen, chosen], right: [...att.right, chosen === s.right] };
    const nq = nextQuestion(next);
    next.served = nq ? [...att.served, nq.code] : att.served; next.current = nq ? nq.code : null;
    // only if the question is still the one waiting (two clicks at once record one answer)
    const saved = await SkillAssessmentAttempt.findOneAndUpdate({ _id: att._id, status: 'open', current: att.current },
      { $set: { chosen: next.chosen, right: next.right, served: next.served, current: next.current, updatedAt: new Date() } }, { returnDocument: 'after', lean: true });
    return attemptView(saved || (await openAttempt(ctx, att._id)));
  }
  // all questions answered → scores, skill gaps, courses and package; saved like the first assessment (flat documents)
  async function finish(ctx, body) {
    const userId = toObjectId(ctx.uid);
    if (await SkillAssessment.exists({ userId })) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
    const att = await openAttempt(ctx, body.attemptId);
    if (att.current) throw new ApiError(400, 'Please answer all the questions first.', 'not_finished');
    const role = roleOf(att.careerRole), isRole = !!(role && role.areas.length);
    const answers = att.served.map((code, i) => { const q = parseCode(code), s = shown(q.area, q.i); return { questionCode: code, area: q.area, chosen: att.chosen[i], correct: att.right[i], difficulty: s.difficulty, topic: s.topic, position: i + 1 }; });
    const scores = att.areas.map((area, pos) => {
      const a = areaOf(area), mine = answers.filter((x) => x.area === area), rating = att.selfRatings[pos] || 1;
      const points = mine.reduce((t, x) => t + (x.correct ? WEIGHT[x.difficulty] : 0), 0);
      const known = mine.length ? Math.round((points / (mine.length * WEIGHT.hard)) * 100) : 0;
      const percent = Math.round(known * 0.8 + ((rating - 1) / 4) * 100 * 0.2), target = targetFor(att.goal, pos, isRole);
      return { area, title: a.title, icon: a.icon, correct: mine.filter((x) => x.correct).length, total: mine.length, knowledgePercent: known, selfRating: rating, percent, level: levelOf(percent),
        targetPercent: target, gapPercent: Math.max(0, target - percent), difficultyReached: DIFFICULTIES[levelAfter(att, area)],
        missedTopics: [...new Set(mine.filter((x) => !x.correct).map((x) => x.topic))] };
    });
    const overallPercent = Math.round(scores.reduce((t, x) => t + x.percent, 0) / scores.length);
    const roleReadiness = Math.round((scores.reduce((t, x) => t + Math.min(1, x.percent / x.targetPercent), 0) / scores.length) * 100);
    const gaps = scores.filter((x) => x.gapPercent > 0).sort((a, b) => b.gapPercent - a.gapPercent);
    const courses = await recommendFor(scores, att.interests || []);
    const level = levelOf(overallPercent), pkg = await suggestPackage(att.goal, level, courses.length, att.learningStyle);
    const now = new Date(), email = ctx.email || null;
    const PERSONAL_KEYS = ['fullName', 'phone', 'gender', 'city', 'state', 'qualification', 'institution', 'passingYear'];
    const doc = { userId, email, ...Object.fromEntries(PERSONAL_KEYS.map((k) => [k, att[k] ?? null])), stage: att.stage, goal: att.goal, hours: att.hours, mirpInterest: att.mirpInterest || null, areas: att.areas,
      method: 'adaptive', careerRole: att.careerRole, careerRoleTitle: role ? role.title : null, interests: att.interests || [], learningStyle: att.learningStyle, teamStyle: att.teamStyle, motivation: att.motivation,
      overallPercent, overallLevel: level, roleReadiness, gapAreas: gaps.map((x) => x.area), strengthAreas: scores.filter((x) => !x.gapPercent).map((x) => x.area),
      focusTopics: [...new Set(gaps.concat(scores.filter((x) => !x.gapPercent)).flatMap((x) => x.missedTopics))].slice(0, 8),
      recommendedCourseNumbers: courses.map((c) => c.courseNumber), recommendedPackage: pkg.code, packageReasons: pkg.reasons, attemptId: att._id, createdAt: now };
    let r;
    try { r = await SkillAssessment.collection.insertOne(doc); } catch (e) {
      if (e && e.code === 11000) throw new ApiError(409, 'You have already completed the skill assessment.', 'already_done');
      throw e;
    }
    const assessmentId = r.insertedId;
    const scoreRows = scores.map((x, i) => ({ assessmentId, userId, email, area: x.area, areaTitle: x.title, position: i + 1, correct: x.correct, total: x.total, knowledgePercent: x.knowledgePercent,
      selfRating: x.selfRating, percent: x.percent, level: x.level, targetPercent: x.targetPercent, gapPercent: x.gapPercent, difficultyReached: x.difficultyReached, missedTopics: x.missedTopics, createdAt: now }));
    await SkillAssessmentScore.collection.insertMany(scoreRows);
    await SkillAssessmentAnswer.collection.insertMany(answers.map((a) => ({ assessmentId, userId, ...a, createdAt: now })));
    await SkillAssessmentAttempt.updateOne({ _id: att._id }, { $set: { status: 'done', updatedAt: now } });
    return report({ ...doc, _id: assessmentId }, scoreRows, courses, await packageCard(pkg.code));
  }
  // courses for the skill gaps (weakest area first, as recommend does), then one for each interest not assessed
  async function recommendFor(scores, interests) {
    const main = await recommend(scores);
    const extra = interests.filter((a) => !scores.some((s) => s.area === a));
    if (!extra.length) return main.map((c) => ({ ...c, reason: reasonFor(c.area, scores, interests) }));
    const found = await onSale(extra.flatMap((a) => areaOf(a).courses));
    const byN = new Map(found.map((c) => [c.courseNumber, c])), have = new Set(main.map((c) => c.courseNumber));
    const more = extra.map((a) => { const n = areaOf(a).courses.find((x) => byN.has(x) && !have.has(x)); if (n) have.add(n); return n && { courseNumber: n, title: byN.get(n).title, area: a, fee: byN.get(n).fee || null }; }).filter(Boolean);
    return [...main.slice(0, 8 - Math.min(more.length, 2)), ...more.slice(0, 2)].map((c) => ({ ...c, reason: reasonFor(c.area, scores, interests) }));
  }
  function reasonFor(area, scores, interests) {
    const s = scores.find((x) => x.area === area), a = areaOf(area), t = a ? a.title : area;
    if (s && s.gapPercent > 0) return 'Closes your ' + t + ' gap (' + s.percent + '% of ' + s.targetPercent + '% needed)';
    if (s && s.gapPercent === 0) return 'Takes your ' + t + ' skills further';
    if (s) return 'Builds your ' + t + ' skills';
    return interests.includes(area) ? 'Matches your interest in ' + t : '';
  }
  // the package that fits: the learner's goal decides the stage; strong scores or several courses move it up a stage
  const GOAL_RANK = { 'Learn for a project or business': 1, 'Grow in my current job': 2, 'An industry certificate': 3, 'An internship': 3, 'Get my first job': 4 };
  const GOAL_FEATURES = { 'Learn for a project or business': ['Courses', 'Practical labs'], 'Grow in my current job': ['Use cases', 'Projects'], 'An industry certificate': ['Assessment', 'Certification'],
    'An internship': ['Internship screening', 'Employer connect'], 'Get my first job': ['Placement preparation', 'Employer connect'] };
  const featureOf = (code, name) => { const f = ((PACKAGE_FEATURES[code] || {}).features || []).find((x) => x[0] === name); return f ? f[1] : null; };
  async function suggestPackage(goal, level, nCourses, learningStyle) {
    const list = await packages();
    if (!list.length) return { code: null, reasons: [] };
    let rank = GOAL_RANK[goal] || 2;
    const reasons = [];
    if (rank === 1 && (level === 'Advanced' || nCourses >= 2)) {
      rank = 2;
      reasons.push(level === 'Advanced' ? 'Your strong scores mean you are ready for practical use cases and a project, not only the basics.' : 'It covers more than one of your recommended courses.');
    }
    const p = list.find((x) => x.sortOrder === rank) || list.filter((x) => x.sortOrder <= rank).pop() || list[0];
    const has = (GOAL_FEATURES[goal] || []).map((k) => featureOf(p.packageCode, k)).filter(Boolean);
    reasons.unshift('Your goal is “' + goal + '”: ' + p.name + (has.length ? ' includes ' + has.join(' and ') + '.' : ' fits it best.'));
    if (level === 'Beginner' && rank >= 3) reasons.push('Your scores show gaps to close first: start with the recommended courses, then the assessment and career steps follow in the same year.');
    if (learningStyle === 'Hands-on labs and projects' && featureOf(p.packageCode, 'Projects')) reasons.push('You learn best hands-on: it includes ' + featureOf(p.packageCode, 'Projects') + ' and ' + featureOf(p.packageCode, 'Practical labs') + '.');
    if (p.skillCredit) reasons.push('Buying it gives you ₹' + Number(p.skillCredit).toLocaleString('en-IN') + ' off your next upgrade.');
    return { code: p.packageCode, reasons };
  }
  async function packageCard(code) { return code ? (await packages()).find((p) => p.packageCode === code) || null : null; }

  /* ---------- packages ---------- */
  let seeded = false;
  const pkView = (p) => ({ packageCode: p.packageCode, name: p.name, price: p.price, skillCredit: p.skillCredit || 0,
    courseLimit: p.courseLimit ?? null, durationDays: p.durationDays || 365, color: p.color || null, sortOrder: p.sortOrder,
    stage: (PACKAGE_FEATURES[p.packageCode] || {}).stage || null, note: (PACKAGE_FEATURES[p.packageCode] || {}).note || null, features: (PACKAGE_FEATURES[p.packageCode] || {}).features || [] });
  async function packages() {
    if (!seeded) {
      for (const p of STANDARD_PACKAGES) {
        const now = new Date();
        await SubscriptionPackage.updateOne({ packageCode: p.packageCode }, { $setOnInsert: { packageCode: p.packageCode, createdAt: now } }, { upsert: true });
        // once per pricing version: the prices and packages above replace what the database had
        await SubscriptionPackage.updateOne({ packageCode: p.packageCode, pricingVersion: { $ne: PACKAGE_PRICING_VERSION } },
          { $set: { ...p, pricingVersion: PACKAGE_PRICING_VERSION, updatedAt: now }, $unset: { effectiveValue: '' } });
      }
      seeded = true;
    }
    const list = await SubscriptionPackage.find({ isActive: { $ne: false } }).sort({ sortOrder: 1 }).lean();
    return list.map(pkView);
  }
  async function packageOf(code) {
    const p = (await packages()).find((x) => x.packageCode === String(code || '').toLowerCase());
    if (!p) throw new ApiError(400, 'Choose a package.', 'bad_request');
    return p;
  }
  // a payment already made for a package that is no longer sold still starts it
  async function anyPackageOf(code) {
    await packages();
    const p = await SubscriptionPackage.findOne({ packageCode: String(code || '').toLowerCase() }).lean();
    if (!p) throw new ApiError(400, 'Choose a package.', 'bad_request');
    return pkView(p);
  }
  const subView = (s) => ({ id: String(s._id), packageCode: s.packageCode, packageName: s.packageName, price: s.price, creditApplied: s.creditApplied || 0, amountPaid: s.amountPaid ?? null, couponCode: s.couponCode || null, couponDiscount: s.couponDiscount || 0,
    skillCredit: s.skillCredit || 0, creditAvailable: creditReady(s),
    courseLimit: s.courseLimit ?? null, coursesUnlocked: s.coursesUnlocked || [], status: s.status, paymentMethod: s.paymentMethod || null,
    chosenCourses: s.chosenCourses || [], paymentReference: s.paymentReference || null, invoiceNumber: s.invoiceNumber || null, startsOn: s.startsOn || null, endsOn: s.endsOn || null, createdAt: s.createdAt });
  // the learner's packages, newest first; a year that has ended is marked expired here
  async function mine(ctx) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const uid = toObjectId(ctx.uid);
    await LearnerSubscription.updateMany({ userId: uid, status: 'active', endsOn: { $lte: new Date() } }, { $set: { status: 'expired', updatedAt: new Date() } });
    const [list, credits] = await Promise.all([LearnerSubscription.find({ userId: uid }).sort({ createdAt: -1 }).limit(20).lean(), availableCredits(uid)]);
    const active = list.find((s) => s.status === 'active');
    // each package with what THIS learner pays now (price − the credit of a package they bought)
    const packs = await packages();
    const withPay = packs.map((p) => ({ ...p, pay: payView(quote(p, creditFor(p, credits, packs))) }));
    const best = credits.find((c) => packs.some((p) => creditFor(p, [c], packs).from)); // a credit some package can use
    return { packages: withPay, credit: { amount: best ? best.amount : 0, fromPackage: best ? best.fromName : null }, subscriptions: list.map(subView), active: active ? subView(active) : null, pending: list.some((s) => s.status === 'pending') };
  }
  const payView = (q) => ({ amount: q.amount, creditApplied: q.creditApplied, creditFrom: q.creditFromName });
  // what the learner pays for package p now (Scan QR and CCAvenue use this)
  async function quoteFor(userId, p) {
    return quote(p, creditFor(p, await availableCredits(userId), await packages()));
  }

  // Scan QR: the payment waits in Admin → QR payments (as a course payment does); approving it starts the year
  async function payByQr(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const p = await packageOf(body.packageCode), uid = toObjectId(ctx.uid);
    const chosen = await pickCourses(uid, body.courses, p);
    const utr = String(body.upiReference || '').replace(/\s/g, '');
    if (!/^\d{12}$/.test(utr)) throw new ApiError(400, 'Enter the 12-digit UPI transaction ID (UTR) from your payment app.', 'bad_request');
    if (await LearnerSubscription.exists({ userId: uid, status: 'pending' })) throw new ApiError(409, 'You already have a package payment under verification.', 'pending');
    if (await QrPayment.exists({ upiReference: utr })) throw new ApiError(409, 'This UTR has already been submitted.', 'duplicate_utr');
    const now = new Date(), billing = body.billing && typeof body.billing === 'object' ? JSON.parse(JSON.stringify(body.billing).slice(0, 4000)) : {};
    // the credit of a package bought before is held for this payment (a second purchase at the same moment cannot use it too)
    const subId = new ObjectId();
    let q = await quoteFor(uid, p);
    if (q.creditFrom && !(await holdCredit(q.creditFrom, subId))) q = quote(p);
    // a coupon typed on the Fee Payment form (only codes for every course work on a package)
    let cp;
    try { cp = await withCoupon(body.couponCode, q.amount, { packageCode: p.packageCode, percentCodes: config.coupons || {}, minFee: config.minFee || 1 }); } catch (e) { await releaseCredit(subId); throw e; }
    let qr;
    try {
      qr = await QrPayment.create({ userId: uid, email: ctx.email, courseNumber: PACKAGE_COURSE_BASE + (p.sortOrder || 0), courseTitle: p.name + ' package',
        packageCode: p.packageCode, amount: cp.amount, listPrice: q.price, creditApplied: q.creditApplied, couponCode: cp.couponCode || undefined, couponDiscount: cp.discount || undefined, upiReference: utr, billing, status: 'pending', submittedAt: now });
    } catch (e) {
      await releaseCredit(subId);
      if (e && e.code === 11000) throw new ApiError(409, 'This UTR has already been submitted.', 'duplicate_utr');
      throw e;
    }
    const s = { _id: subId, userId: uid, email: ctx.email, packageCode: p.packageCode, packageName: p.name, price: p.price, creditApplied: q.creditApplied, creditFrom: q.creditFrom, amountPaid: cp.amount, couponCode: cp.couponCode || undefined, couponDiscount: cp.discount || undefined, skillCredit: p.skillCredit, courseLimit: p.courseLimit,
      coursesUnlocked: [], chosenCourses: chosen, status: 'pending', paymentMethod: 'UPI (QR)', paymentReference: utr, qrPaymentId: qr._id, createdAt: now, updatedAt: now };
    await LearnerSubscription.collection.insertOne(s);
    return { subscription: subView(s) };
  }
  // the courses a learner picks before paying for a package (recommended ones first in the portal): each must be a course
  // that can be opened with a package and that the learner does not have yet, and no more than the package allows
  async function pickCourses(userId, list, p) {
    if (list == null) return [];
    if (!Array.isArray(list)) throw new ApiError(400, 'Choose your courses again.', 'bad_request');
    const nums = [...new Set(list.map((x) => parseInt(x, 10)))];
    if (nums.some((n) => !(n > 0)) || nums.length > 100) throw new ApiError(400, 'Choose your courses again.', 'bad_request');
    if (p.courseLimit != null && nums.length > p.courseLimit) throw new ApiError(400, `The ${p.name} package opens ${p.courseLimit} course${p.courseLimit === 1 ? '' : 's'}. Choose up to ${p.courseLimit}.`, 'too_many_courses');
    if (!nums.length) return [];
    const ok = new Map((await onSale(nums)).map((c) => [c.courseNumber, c]));
    const bad = nums.find((n) => !ok.has(n));
    if (bad) throw new ApiError(400, 'One of the courses you chose cannot be opened with a package. Please choose again.', 'bad_course');
    const notHere = nums.map((n) => ok.get(n)).find((c) => !inPackage(c, p.packageCode));
    if (notHere) throw new ApiError(400, `${notHere.title} can be opened only with the ${onlyIn(notHere)} package. Choose another course or a bigger package.`, 'course_not_in_package');
    for (const n of nums) if (await hasEnrollment(userId, n)) throw new ApiError(409, `You already have ${ok.get(n).title}. Choose another course.`, 'already_enrolled');
    return nums;
  }
  const openable = (c) => !!c && !c.isHidden && !c.comingSoon && c.fee > 0;

  // a paid package (CCAvenue, or a Scan QR payment Admin approved): the year starts now, and the courses chosen before
  // paying open at once (one that cannot open any more, e.g. bought meanwhile, is skipped; the learner picks another later)
  async function activate(args) {
    const s = await startPackage(args);
    const want = args.courses && args.courses.length ? args.courses : s.chosenCourses || [];
    let sub = s;
    for (const n of want) {
      try { sub = (await openWithPackage(s._id, n)).sub; } catch (e) { if (!e || !e.status || e.status >= 500) throw e; }
    }
    return sub;
  }
  async function startPackage({ userId, email, packageCode, amountPaid, paymentMethod, paymentReference, orderNumber, qrPaymentId, creditApplied, creditFrom, couponCode, couponDiscount }) {
    const p = await anyPackageOf(packageCode), now = new Date();
    const set = { status: 'active', amountPaid: amountPaid ?? p.price, creditEarned: p.skillCredit || 0, paymentMethod, paymentReference: paymentReference || null, invoiceNumber: await nextInvoiceNumber(),
      startsOn: now, endsOn: new Date(now.getTime() + (p.durationDays || 365) * DAY), updatedAt: now };
    if (qrPaymentId) {
      // once per payment: approving it again changes nothing
      const s = await LearnerSubscription.findOneAndUpdate({ qrPaymentId, status: { $in: ['pending', 'rejected'] } }, { $set: set }, { returnDocument: 'after', lean: true });
      if (s) return s;
      const had = await LearnerSubscription.findOne({ qrPaymentId }).lean();
      if (had) return had;
    }
    // CCAvenue: the credit worked out with the order is used now
    const doc = { _id: new ObjectId(), userId: toObjectId(String(userId)), email, packageCode: p.packageCode, packageName: p.name, price: p.price, creditApplied: creditApplied || 0, creditFrom: creditFrom || null,
      skillCredit: p.skillCredit, courseLimit: p.courseLimit, coursesUnlocked: [], orderNumber: orderNumber || null, qrPaymentId: qrPaymentId || null, createdAt: now, ...set };
    if (couponCode) Object.assign(doc, { couponCode, couponDiscount: couponDiscount || 0 });
    if (creditFrom) await holdCredit(creditFrom, doc._id);
    await LearnerSubscription.collection.insertOne(doc);
    return doc;
  }
  // Admin approved or rejected a payment in QR payments: a package payment starts (or ends) its subscription
  async function qrDecided(qrDocs) {
    for (const q of qrDocs) {
      if (!q || !q.packageCode) continue;
      if (q.status === 'approved') await activate({ userId: q.userId, email: q.email, packageCode: q.packageCode, amountPaid: q.amount, paymentMethod: 'UPI (QR)', paymentReference: q.upiReference, qrPaymentId: q._id });
      else if (q.status === 'rejected') {
        const s = await LearnerSubscription.findOneAndUpdate({ qrPaymentId: q._id, status: 'pending' }, { $set: { status: 'rejected', updatedAt: new Date() } }, { lean: true });
        if (s) await releaseCredit(s._id); // the credit can be used again
      }
    }
  }

  // open a course with the active package: an enrolment, as for a paid course
  async function unlock(ctx, body = {}) {
    if (!ctx.uid) throw new ApiError(401, 'Please log in', 'no_session');
    const uid = toObjectId(ctx.uid), n = parseInt(body.courseNumber, 10), now = new Date();
    const s = await LearnerSubscription.findOne({ userId: uid, status: 'active', endsOn: { $gt: now } }).sort({ endsOn: -1 }).lean();
    if (!s) throw new ApiError(403, 'You need an active package to open courses this way.', 'no_package');
    const { sub, course } = await openWithPackage(s._id, n);
    return { courseNumber: n, title: course.title, subscription: subView(sub) };
  }
  // one course into an active package: an enrolment like a paid course (used by unlock and when a package is paid)
  async function openWithPackage(subId, n) {
    const now = new Date(), s = await LearnerSubscription.findOne({ _id: subId, status: 'active' }).lean();
    if (!s) throw new ApiError(403, 'You need an active package to open courses this way.', 'no_package');
    const uid = s.userId;
    const c = n > 0 ? await Course.findOne({ courseNumber: n, isDeleted: { $ne: true }, ...PORTAL_COURSE }).lean() : null;
    if (!openable(c)) throw new ApiError(400, 'This course cannot be opened with a package yet.', 'bad_course');
    if (!inPackage(c, s.packageCode)) throw new ApiError(400, `${c.title} can be opened only with the ${onlyIn(c)} package.`, 'course_not_in_package');
    if (await hasEnrollment(uid, n)) throw new ApiError(409, 'You already have this course.', 'already_enrolled');
    // take a place in the package (the limit is checked in the same step, so two clicks cannot pass it)
    const room = s.courseLimit == null ? {} : { $expr: { $lt: [{ $size: { $ifNull: ['$coursesUnlocked', []] } }, s.courseLimit] } };
    const took = await LearnerSubscription.findOneAndUpdate({ _id: s._id, status: 'active', coursesUnlocked: { $ne: n }, ...room },
      { $push: { coursesUnlocked: n }, $set: { updatedAt: now } }, { returnDocument: 'after', lean: true });
    if (!took) throw new ApiError(409, `Your ${s.packageName} package has no courses left (${s.courseLimit}). Choose a bigger package to open more.`, 'package_full');
    try {
      await LearnerProgress.updateOne({ userId: uid }, { $set: { updatedAt: now }, $setOnInsert: { lmsData: {} } }, { upsert: true });
      await addEnrollment(uid, { courseNumber: n, courseTitle: c.title || '', transactionId: s.paymentReference || String(s._id), invoiceNumber: s.invoiceNumber || '',
        orderNumber: s.orderNumber || '', enrolledOn: now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }), completedLessons: [], amountPaid: 0,
        listPrice: c.fee, couponCode: '', paymentMethod: 'Package · ' + s.packageName, packageCode: s.packageCode, packageEndsOn: s.endsOn, billing: {} });
    } catch (e) {
      await LearnerSubscription.updateOne({ _id: s._id }, { $pull: { coursesUnlocked: n } });
      throw e;
    }
    return { sub: took, course: c };
  }

  /* ---------- Admin ---------- */
  async function staffList(q = {}) {
    const lim = Math.min(500, Math.max(1, parseInt(q.limit, 10) || 200));
    const [assessments, subscriptions] = await Promise.all([
      SkillAssessment.find({}).sort({ createdAt: -1 }).limit(lim).lean(),
      LearnerSubscription.find({}).sort({ createdAt: -1 }).limit(lim).lean(),
    ]);
    const rows = await SkillAssessmentScore.find({ assessmentId: { $in: assessments.map((d) => d._id) } }).lean();
    const by = new Map();
    for (const x of rows) { const k = String(x.assessmentId); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
    return { assessments: assessments.map((d) => ({ email: d.email, ...report(d, by.get(String(d._id)) || [], (d.recommendedCourseNumbers || []).map((n) => ({ courseNumber: n }))) })), subscriptions: subscriptions.map((s) => ({ email: s.email, ...subView(s) })) };
  }

  return { questions, start, answer, submit, latest, packages, mine, quoteFor, pickCourses, payByQr, activate, qrDecided, unlock, staffList };
}

export { AREAS };
