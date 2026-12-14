// Courses and their videos.
// Course content lives in MongoDB (collection courses: details, modules, lessons, quizzes, capstones).
// Lesson files are in Amazon S3. Learners never get an S3 address in the course data:
//   - enrolled learners and staff get links to this server, /api/media/<token>/<file>, which check the token
//     (course, learner, expiry) and then send the browser to the file on S3 (a signed S3 link when AWS keys are set);
//   - everyone else gets the course details, module and lesson titles and how many quiz questions there are, with every
//     file link empty and no question text, options or answers.
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Course } from '../models/index.js';
import { enrollmentDocsOf } from '../models/learner-enrollments.js';
import { PORTAL_COURSE, COURSE_PAGE_FIELDS } from '../models/course.model.js';
import { withParts } from '../models/course-parts.js';
import { toObjectId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';

const MEDIA_KEYS = new Set(['fileUrl', 'alternateUrl', 'url', 'pdf', 'video', 'src']);
const isImage = (s) => s.startsWith('data:image/') || /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(s);

export function createCourseService({ config, s3 }) {
  // course ids this caller may watch: 'all' for staff, else the signed-in learner's enrolments
  async function watchable(ctx) {
    if (await ctx.isStaff()) return 'all';
    if (!ctx.uid) return new Set();
    return new Set((await enrollmentDocsOf(toObjectId(ctx.uid))).map((e) => String(e.courseNumber)));
  }
  const canWatch = (can, id) => can === 'all' || (can && can.has(String(id)));

  // top S3 folders used by a course (a media token only opens files in these folders)
  function folders(node, out = new Set()) {
    if (typeof node === 'string') { const p = s3.parse(node); if (p) out.add(p.keyPath.split('/')[0]); }
    else if (Array.isArray(node)) node.forEach((x) => folders(x, out));
    else if (node && typeof node === 'object') Object.values(node).forEach((x) => folders(x, out));
    return out;
  }
  // The same learner gets the same link for up to an hour (counted from the start of the hour), so an unchanged course
  // list is answered with "304 not changed". A link never lives longer than mediaLinkHours.
  function mediaToken(courseId, uid, dirs) {
    const life = Math.round(config.mediaLinkHours * 3600), step = Math.max(1, Math.min(3600, Math.floor(life / 6)));
    const iat = Math.floor(Date.now() / 1000 / step) * step;
    return jwt.sign({ c: courseId, u: uid || null, p: [...dirs].sort(), iat }, config.jwtSecret, { algorithm: 'HS256', expiresIn: life });
  }
  // S3 links → this server's media links (enrolled), or empty (not enrolled)
  function rewrite(node, token) {
    if (Array.isArray(node)) return node.map((x) => rewrite(x, token));
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') {
        const p = s3.parse(v);
        if (token) out[k] = p ? `${config.publicUrl}/api/media/${token}/${p.keyPath}` : v;
        else out[k] = (MEDIA_KEYS.has(k) && !isImage(v)) || p ? '' : v;
      } else out[k] = rewrite(v, token);
    }
    return out;
  }

  // quiz questions as someone not enrolled gets them: the same number of entries ("MCQ test · 5 questions"), no content
  const LOCKED_QUESTION = { question: '', options: [''], correctOption: 0, isLocked: true };
  const lockQuizzes = (cur) => (Array.isArray(cur) ? cur.map((m) => (m && Array.isArray(m.quiz) ? { ...m, quiz: m.quiz.map(() => LOCKED_QUESTION) } : m)) : cur);

  // one site_courses row ({ courseNumber, content, … }) as this caller may see it
  function viewRow(row, can, ctx) {
    if (!row || !row.content || typeof row.content !== 'object' || (!row.content.curriculum && !row.content.mediaBaseUrl)) return row;
    const content = { ...row.content };
    if (canWatch(can, row.courseNumber)) {
      const dirs = folders([content.curriculum, content.mediaBaseUrl]);
      if (!dirs.size) return row;
      const token = mediaToken(row.courseNumber, ctx.uid, dirs);
      if (content.curriculum) content.curriculum = rewrite(content.curriculum, token);
      if (content.mediaBaseUrl) { const p = s3.parse(content.mediaBaseUrl); content.mediaBaseUrl = p ? `${config.publicUrl}/api/media/${token}/${p.keyPath}` : content.mediaBaseUrl; }
    } else {
      if (content.curriculum) content.curriculum = lockQuizzes(rewrite(content.curriculum, null));
      if (content.mediaBaseUrl) content.mediaBaseUrl = '';
    }
    return { ...row, content };
  }
  async function viewRows(rows, ctx) {
    if (!rows || !rows.length) return rows;
    const can = await watchable(ctx);
    // the public page's fields are for Admin → Courses; the portal itself does not show them
    const own = (r) => (can === 'all' || !r || !r.content ? r : { ...r, content: Object.fromEntries(Object.entries(r.content).filter(([k]) => !COURSE_PAGE_FIELDS.includes(k))) });
    return rows.map((r) => viewRow(imageLink(own(r)), can, ctx));
  }

  // Course pictures are stored inside the course (data:image/…;base64). In course lists they become a link to
  // /api/course-image/<id>?v=<hash>, so the list stays small and the browser keeps each picture in its cache.
  const IMG = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
  const IMG_LINK = /^(?:https?:\/\/[^/]+)?\/api\/course-image\/(\d+)(?:\?.*)?$/;
  const hashOf = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
  function imageLink(row) {
    const img = row && row.content && row.content.coverImage;
    if (typeof img !== 'string' || !/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(img)) return row;
    return { ...row, content: { ...row.content, coverImage: `${config.publicUrl}/api/course-image/${row.courseNumber}?v=${hashOf(img)}` } };
  }
  // GET /api/course-image/<id>: the picture itself ({ type, body }), or 404
  async function image(id) {
    if (!/^\d{1,9}$/.test(String(id))) throw new ApiError(404, 'No picture');
    const d = await Course.findOne({ courseNumber: +id, isDeleted: { $ne: true } }, { coverImage: 1 }).lean();
    const m = d && typeof d.coverImage === 'string' && d.coverImage.match(IMG);
    if (!m) throw new ApiError(404, 'No picture');
    return { type: m[1], body: Buffer.from(m[2], 'base64'), etag: '"' + hashOf(d.coverImage) + '"' };
  }
  // course data saved by Admin with a picture link: put the stored picture of that course back
  async function restoreImages(values) {
    const one = async (v) => {
      const m = v && v.content && typeof v.content.coverImage === 'string' && v.content.coverImage.match(IMG_LINK);
      if (!m) return v;
      const d = await Course.findOne({ courseNumber: +m[1] }, { coverImage: 1 }).lean();
      return { ...v, content: { ...v.content, coverImage: (d && d.coverImage) || '' } };
    };
    return Array.isArray(values) ? Promise.all(values.map(one)) : one(values);
  }

  // course data saved by Admin from a page that still held the visitor's copy: put the stored questions back, so the
  // locked entries above can never replace a real quiz
  async function restoreQuizzes(values) {
    const isLocked = (m) => m && Array.isArray(m.quiz) && m.quiz.some((q) => q && q.isLocked);
    const one = async (v) => {
      const cur = v && v.content && v.content.curriculum;
      if (!Array.isArray(cur) || !cur.some(isLocked)) return v;
      const d = await Course.findOne({ courseNumber: +v.courseNumber || 0 }).lean();
      const stored = d ? (await withParts([d]))[0].curriculum || [] : [];
      const fixed = cur.map((m) => {
        if (!isLocked(m)) return m;
        const old = stored.find((x) => x.moduleCode === m.moduleCode);
        if (!old) throw new ApiError(409, 'This page has an old copy of the course. Reload the page and save again.', 'stale_course');
        return { ...m, quiz: old.quiz };
      });
      return { ...v, content: { ...v.content, curriculum: fixed } };
    };
    return Array.isArray(values) ? Promise.all(values.map(one)) : one(values);
  }

  // the portal's courses for the website's COURSES menu
  async function list() {
    const rows = await Course.find({ isDeleted: { $ne: true }, isHidden: { $nin: [1, true] }, category: { $ne: 'Test' }, courseNumber: { $lt: 999000 }, ...PORTAL_COURSE },
      { _id: 0, courseNumber: 1, title: 1, category: 1, comingSoon: 1 }).sort({ courseNumber: 1 }).lean();
    return rows.map(({ comingSoon, ...c }) => (comingSoon ? { ...c, comingSoon: true } : c));
  }

  // GET /api/media/<token>/<file>: where to send the browser (throws when the token or file is not allowed)
  async function openMedia(token, keyPath) {
    let p;
    try { p = jwt.verify(String(token || ''), config.jwtSecret, { algorithms: ['HS256'] }); } catch { throw new ApiError(403, 'This video link has expired. Reload the page.', 'media_expired'); }
    const parts = String(keyPath || '').split('/');
    // every part must be a real name: no empty, "." or ".." parts, also when encoded (%2e%2e), and valid encoding
    const ok = parts.length > 1 && parts.every((x) => { try { const d = decodeURIComponent(x.replace(/\+/g, ' ')); return d !== '' && d !== '.' && d !== '..' && !/[\\\0]/.test(d); } catch { return false; } });
    if (!ok || !Array.isArray(p.p) || !p.p.includes(parts[0])) throw new ApiError(403, 'Not allowed', 'media_forbidden');
    return s3.openUrl(keyPath);
  }

  // course data being saved (Admin): this server's media links back to the permanent S3 address
  const MEDIA_LINK = /https?:\/\/[^"\/\s]+\/api\/media\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\//g;
  function toStored(data) {
    if (!data || typeof data !== 'object') return data;
    const s = JSON.stringify(data);
    if (!s.includes('/api/media/')) return data;
    return JSON.parse(s.replace(MEDIA_LINK, `https://${config.aws.bucket}.s3.${config.aws.region}.amazonaws.com/`));
  }

  return { watchable, viewRows, imageLink, list, openMedia, toStored, image, restoreImages, restoreQuizzes };
}
