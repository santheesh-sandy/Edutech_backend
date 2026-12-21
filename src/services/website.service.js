// The website content kept in MongoDB: courses, jobs, hackathons, search results and coupons. Each method sends only the
// fields the page uses: no _id, dates, sort numbers, keywords or hidden entries.
// Page texts and policies are not here: they are JSON files in the frontend (src/mocks).
import { Course, CourseModule, CourseLesson, CourseCapstone, JobOpening, Hackathon, SearchEntry, findCoupon } from '../models/index.js';
import { PAGE_ONLY_TYPES, PORTAL_COURSE, flagsOff } from '../models/course.model.js';
import { couponKey } from '../models/coupon.model.js';
import { ApiError } from '../utils/api-error.js';

const ACTIVE = { isActive: { $ne: false } };
const BY_ORDER = { sortOrder: 1, _id: 1 };
// fields that never leave the server on public answers
const INTERNAL = { _id: 0, isActive: 0, sortOrder: 0, createdAt: 0, updatedAt: 0, updatedBy: 0 };
const text = (v, max = 100) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isPortal = (c) => !PAGE_ONLY_TYPES.includes(c.courseType);

// --- courses (collection "courses") → what the pages show ---
// courses with a public page: they have a page address and are neither hidden nor deleted
const WITH_PAGE = { slug: { $gt: '' }, isDeleted: { $ne: true }, ...flagsOff('isHidden') };
const NUMBERED = { sortOrder: 1, courseNumber: 1 };
const CARD_FIELDS = {
  _id: 0, courseNumber: 1, slug: 1, courseType: 1, title: 1, level: 1, pageImage: 1, fee: 1, skills: { $slice: 3 }, durationHours: 1, comingSoon: 1, updatedAt: 1,
  programTitle: 1, category: 1, trackLabel: 1, domainLabel: 1, duration: 1, courseDays: 1, isHighDemand: 1, originalPrice: 1, 'hero.description': 1,
};
const PAGE_HIDES = { slugAliases: 0, slugKeywords: 0, programCode: 0, coverImage: 0, sortOrder: 0, createdAt: 0, updatedBy: 0, isDeleted: 0, isHidden: 0 };
const withoutEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));
// "PPT 2: Basic LED circuit (part 1)" → "Basic LED circuit"
const topicOf = (t) => String(t || '').replace(/^\s*(ppt|pdf|video|doc|slides?)\b[^:]{0,20}:\s*/i, '').replace(/\s*\(part \d+\)\s*$/i, '').trim();

// ?page=1&size=20 → skip / limit, and the numbers sent back with the list
function paging(q) {
  const whole = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
  const page = Math.max(whole(q.page, 1), 1), size = Math.min(Math.max(whole(q.size, 50), 1), 100);
  return { page, size, skip: (page - 1) * size, info: (totalItems) => ({ page, size, totalItems, totalPages: Math.ceil(totalItems / size) }) };
}

export function createWebsiteService({ auth, config, courseService }) {
  // the parts every course answer has, for both kinds of course
  function basics(c) {
    const portal = isPortal(c);
    return withoutEmpty({
      slug: c.slug, courseType: portal ? 'portal' : c.courseType, path: portal ? `/courses/project-based/${c.slug}` : `/courses/${c.slug}`,
      title: c.title, level: c.level, price: c.fee, originalPrice: c.originalPrice, comingSoon: c.comingSoon ? true : undefined,
      duration: portal ? (c.durationHours ? `${c.durationHours} Hours` : undefined) : c.duration,
      image: c.pageImage || undefined,
    });
  }
  // portal courses without a page picture show their cover image (none at all: the website's own default picture)
  async function withCovers(rows) {
    const need = rows.filter((c) => !c.pageImage && isPortal(c));
    if (!need.length) return rows;
    const covers = await Course.find({ courseNumber: { $in: need.map((c) => c.courseNumber) } }, { _id: 0, courseNumber: 1, title: 1, coverImage: 1 }).lean();
    for (const c of need) {
      const d = covers.find((x) => x.courseNumber === c.courseNumber) || { courseNumber: c.courseNumber, title: c.title };
      if (courseService) { c.pageImage = await courseService.coverLink(d); continue; }
      const img = d.coverImage || '';
      c.pageImage = img.startsWith('data:image/') ? `${config.publicUrl}/api/course-image/${c.courseNumber}?v=${c.updatedAt ? +new Date(c.updatedAt) : 0}` : img;
    }
    return rows;
  }
  function card(c) {
    if (isPortal(c)) return { ...basics(c), skills: c.skills || [] };
    const { programTitle, category, trackLabel, domainLabel, courseDays, isHighDemand } = c;
    return withoutEmpty({ ...basics(c), programTitle, category, trackLabel, domainLabel, courseDays, isHighDemand, description: c.hero?.description });
  }

  // ?type=portal | google | jobRole
  async function courses(q) {
    const f = { ...WITH_PAGE }, p = paging(q), type = text(q.type);
    if (type) Object.assign(f, type === 'portal' ? PORTAL_COURSE : { courseType: type });
    if (text(q.category)) f.category = text(q.category);
    const [rows, total] = await Promise.all([
      Course.find(f, CARD_FIELDS).sort({ courseType: 1, ...NUMBERED }).skip(p.skip).limit(p.size).lean(),
      Course.countDocuments(f),
    ]);
    return { data: (await withCovers(rows)).map(card), pagination: p.info(total) };
  }

  // the course an address means: its slug, another name for it, or a word in it ("/courses/gcp-genai" → generative-ai)
  async function findSlug(raw) {
    const slug = text(raw).toLowerCase().replace(/-project-based$/, '');
    if (!slug) return null;
    const exact = await Course.findOne({ ...WITH_PAGE, slug }, { slug: 1 }).lean()
      || await Course.findOne({ ...WITH_PAGE, slugAliases: slug }, { slug: 1 }).lean();
    if (exact) return exact.slug;
    // the address of a hidden or removed course: not found, rather than another course with a similar name
    if (await Course.exists({ $or: [{ slug }, { slugAliases: slug }] })) return null;
    const rows = await Course.find({ ...WITH_PAGE, slugKeywords: { $exists: true } }, { slug: 1, courseType: 1, slugKeywords: 1 }).sort({ courseType: -1, ...NUMBERED }).lean();
    const hit = rows.find((c) => !(c.courseType === 'jobRole' && slug.includes('google')) && c.slugKeywords.some((k) => slug.includes(k)));
    return hit ? hit.slug : null;
  }

  // a portal course's page: modules, projects, outcomes and job roles are the ones learners get in the portal
  async function portalPage(c) {
    const courseId = c._id;
    const [mods, lessons, capstones] = await Promise.all([
      CourseModule.find({ courseId }, { title: 1 }).sort({ moduleNumber: 1 }).lean(),
      CourseLesson.find({ courseId }, { title: 1, moduleId: 1 }).sort({ lessonNumber: 1 }).lean(),
      CourseCapstone.find({ courseId }, { title: 1, brief: 1, tools: 1 }).sort({ capstoneNumber: 1 }).lean(),
    ]);
    const topics = (m) => [...new Set(lessons.filter((l) => String(l.moduleId) === String(m._id)).map((l) => topicOf(l.title)))].filter((t) => t && t !== m.title).slice(0, 4);
    const modules = mods.length ? mods.map((m) => ({ title: m.title, topics: topics(m) }))
      : c.pageModules || (c.learningOutcomes || []).map((title) => ({ title }));
    const projects = capstones.length ? capstones.map((p) => withoutEmpty({ title: p.title, description: p.brief, tools: p.tools })) : c.pageProjects || [];
    return {
      ...basics(c),
      description: c.pageDescription || c.summary || '',
      skills: c.skills || [], outcomes: c.learningOutcomes || [],
      modules: modules.map((m, i) => ({ number: String(i + 1).padStart(2, '0'), ...m })),
      projects, careerRoles: (c.jobRoles || []).map((title) => ({ title })),
    };
  }
  async function course(rawSlug) {
    const slug = await findSlug(rawSlug);
    const c = slug && await Course.findOne({ slug }, PAGE_HIDES).lean();
    if (!c) throw new ApiError(404, 'Course not found');
    if (isPortal(c)) return portalPage((await withCovers([c]))[0]);
    const { _id, courseNumber, updatedAt, fee, pageImage, ...page } = c;
    return { ...page, ...basics(c) };
  }

  async function jobs(q) {
    const f = { ...ACTIVE }, p = paging(q);
    if (text(q.listingType)) f.listingType = text(q.listingType);
    const [rows, total] = await Promise.all([
      JobOpening.find(f, { ...INTERNAL, listingType: 0 }).sort(BY_ORDER).skip(p.skip).limit(p.size).lean(),
      JobOpening.countDocuments(f),
    ]);
    return { data: rows.map(({ jobCode, ...j }) => ({ id: jobCode, ...j })), pagination: p.info(total) };
  }

  async function hackathons() {
    const rows = await Hackathon.find(ACTIVE, INTERNAL).sort(BY_ORDER).lean();
    const of = (s) => rows.filter((h) => h.eventStatus === s).map(({ hackathonCode, eventStatus, ...h }) => ({ id: hackathonCode, ...h }));
    return { active: of('active'), previous: of('previous') };
  }

  // best matches first: title, then keywords, then category and description
  async function search(q) {
    const s = text(q, 80).toLowerCase();
    if (!s) return [];
    const words = s.split(/\s+/);
    const rows = await SearchEntry.find(ACTIVE, { _id: 0, entryCode: 1, title: 1, category: 1, categoryKey: 1, badge: 1, path: 1, description: 1, keywords: 1 }).sort(BY_ORDER).lean();
    const score = (e) => {
      const title = e.title.toLowerCase(), desc = (e.description || '').toLowerCase(), cat = e.category.toLowerCase(), keys = (e.keywords || []).map((k) => k.toLowerCase());
      let n = title === s ? 120 : title.startsWith(s) ? 80 : title.includes(s) ? 50 : 0;
      for (const k of keys) n += k === s ? 90 : k.startsWith(s) ? 60 : k.includes(s) ? 40 : 0;
      if (cat.includes(s)) n += 30;
      if (desc.includes(s)) n += 20;
      if (words.length > 1 && words.every((w) => title.includes(w) || desc.includes(w) || cat.includes(w) || keys.some((k) => k.includes(w)))) n += 45;
      return n;
    };
    return rows.map((e) => ({ e, n: score(e) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)
      .map(({ e }) => ({ id: e.entryCode, title: e.title, category: e.category, categoryKey: e.categoryKey, badge: e.badge, path: e.path, description: e.description }));
  }

  // course (optional): the course the code is typed for; a code limited to other courses is refused for it.
  // forPackage: typed for a yearly package (the Fee Payment form): true, or the packageCode (a code limited to some
  // packages works only for those; without the packageCode only codes for every course and package work).
  // A % code of PAYMENT_COUPONS (.env) gives { couponCode, percentOff } (the payment applies it too).
  async function coupon(code, ip, course, forPackage) {
    if (!(await auth.limit('coupon:' + (ip || ''), 20, 300))) throw new ApiError(429, 'Too many tries. Please wait a few minutes.', 'rate_limited');
    const k = couponKey(code), pct = ((config && config.coupons) || {})[k];
    const minFee = (config && config.minFee) || 1; // the lowest a payment goes, as the payment works it out
    if (pct) return { couponCode: k, percentOff: pct, minFee };
    const n = Number(course), pkg = typeof forPackage === 'string' && forPackage ? forPackage : undefined;
    const c = await findCoupon(k, pkg ? undefined : Number.isInteger(n) && n > 0 ? n : undefined, pkg);
    if (!c) throw new ApiError(404, 'Invalid coupon code. Please try again.', 'invalid_coupon');
    if (c.notForCourse) throw new ApiError(400, forPackage ? 'This coupon code is not valid for this package.' : 'This coupon code is not valid for this course.', 'coupon_not_for_course');
    const { courseNumbers, packageCodes, fixedPrice, ...out } = c;
    return { ...out, ...(courseNumbers && courseNumbers.length ? { courseNumbers } : {}), ...(packageCodes && packageCodes.length ? { packageCodes } : {}), ...(fixedPrice > 0 ? { fixedPrice } : {}), minFee };
  }

  return { courses, course, jobs, hackathons, search, coupon };
}
