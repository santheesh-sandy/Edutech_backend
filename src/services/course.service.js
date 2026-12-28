// Courses and their videos.
// Course content lives in MongoDB (collection courses: details, modules, lessons, quizzes, capstones).
// Lesson files are in Amazon S3. Learners never get a lasting S3 address in the course data:
//   - enrolled learners and staff get signed S3 links (straight to AWS, valid for MEDIA_LINK_HOURS); course 1's S3 folder
//     (mediaBaseUrl) stays a link to this server, /api/media/<token>/<file>, plus mediaFiles: every file of that folder
//     with its own signed S3 link (the portal uses those first);
//   - everyone else gets the course details, module and lesson titles and how many quiz questions there are, with every
//     file link empty and no question text, options or answers.
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Course } from '../models/index.js';
import { enrollmentDocsOf } from '../models/learner-enrollments.js';
import { PORTAL_COURSE, COURSE_PAGE_FIELDS, flagsOff } from '../models/course.model.js';
import { withParts } from '../models/course-parts.js';
import { toObjectId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';
import { keyOf } from './s3.service.js';
import { startDay, hasStarted } from './course-start.js';

const MEDIA_KEYS = new Set(['fileUrl', 'alternateUrl', 'url', 'pdf', 'video', 'src']);
const isImage = (s) => s.startsWith('data:image/') || /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(s);

export function createCourseService({ config, s3 }) {
  // courses this caller may watch: 'all' for staff, else the signed-in learner's enrolments (course number → opens early)
  async function watchable(ctx) {
    if (await ctx.isStaff()) return 'all';
    if (!ctx.uid) return new Map();
    return new Map((await enrollmentDocsOf(toObjectId(ctx.uid))).map((e) => [String(e.courseNumber), !!e.opensEarly]));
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
  // S3 links → signed S3 links (enrolled: signed = Map keyPath → link), or empty (not enrolled: signed = null)
  function rewrite(node, signed) {
    if (Array.isArray(node)) return node.map((x) => rewrite(x, signed));
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') {
        const p = s3.parse(v);
        if (signed) out[k] = p ? signed.get(p.keyPath) || v : v;
        else out[k] = (MEDIA_KEYS.has(k) && !isImage(v)) || p ? '' : v;
      } else out[k] = rewrite(v, signed);
    }
    return out;
  }
  // every S3 key path in a course's lessons
  function keyPaths(node, out = new Set()) {
    if (typeof node === 'string') { const p = s3.parse(node); if (p) out.add(p.keyPath); }
    else if (Array.isArray(node)) node.forEach((x) => keyPaths(x, out));
    else if (node && typeof node === 'object') Object.values(node).forEach((x) => keyPaths(x, out));
    return out;
  }
  // Signed S3 links. All links made in the same part of the hour are the same (signed from its start), so an unchanged
  // course list is still answered with "304 not changed"; each lasts MEDIA_LINK_HOURS from then.
  const signedCache = new Map();
  async function sign(paths) {
    const life = Math.round(config.mediaLinkHours * 3600), step = Math.max(1, Math.min(3600, Math.floor(life / 6)));
    const t = Math.floor(Date.now() / 1000 / step) * step, out = new Map();
    if (signedCache.size > 50000) signedCache.clear();
    await Promise.all([...paths].map(async (kp) => {
      let c = signedCache.get(kp);
      if (!c || c.t !== t) { c = { t, url: await s3.signedGet(kp, life, new Date(t * 1000)) }; signedCache.set(kp, c); }
      out.set(kp, c.url);
    }));
    return out;
  }
  // the files in a course folder (course 1's mediaBaseUrl), read again after 10 minutes: key paths below the folder
  const folderCache = new Map();
  async function folderFiles(baseKeyPath) {
    const c = folderCache.get(baseKeyPath);
    if (c && Date.now() - c.at < 600000) return c.files;
    let files = c ? c.files : [];
    try {
      const prefix = keyOf(baseKeyPath).replace(/\/?$/, '/');
      files = (await s3.list(prefix)).map((o) => o.key).filter((k) => /\.(mp4|m4v|webm|mov|pptx?|pdf|docx?|xlsx?)$/i.test(k))
        .map((k) => s3.parse(s3.urlOf(k)).keyPath);
    } catch (e) { console.error('[media] could not list S3 ' + baseKeyPath + ': ' + (e && e.message)); }
    folderCache.set(baseKeyPath, { at: Date.now(), files });
    return files;
  }

  // quiz questions as someone not enrolled gets them: the same number of entries ("MCQ test · 5 questions"), no content
  const LOCKED_QUESTION = { question: '', options: [''], correctOption: 0, isLocked: true };
  const lockQuizzes = (cur) => (Array.isArray(cur) ? cur.map((m) => (m && Array.isArray(m.quiz) ? { ...m, quiz: m.quiz.map(() => LOCKED_QUESTION) } : m)) : cur);

  // one site_courses row ({ courseNumber, content, … }) as this caller may see it
  async function viewRow(row, can, ctx) {
    if (!row || !row.content || typeof row.content !== 'object' || (!row.content.curriculum && !row.content.mediaBaseUrl && !row.content.courseMaterials)) return row;
    const content = { ...row.content };
    if (canWatch(can, row.courseNumber) && (can === 'all' || hasStarted(row.courseNumber, content.learningStartsOn))) {
      const dirs = folders([content.curriculum, content.courseMaterials, content.mediaBaseUrl]);
      if (!dirs.size) return row;
      const paths = keyPaths([content.curriculum, content.courseMaterials]);
      const base = content.mediaBaseUrl && s3.parse(content.mediaBaseUrl);
      const inFolder = base ? await folderFiles(base.keyPath) : [];
      const signed = await sign([...paths, ...inFolder]);
      if (content.curriculum) content.curriculum = rewrite(content.curriculum, signed);
      if (content.courseMaterials) content.courseMaterials = rewrite(content.courseMaterials, signed);
      if (base) {
        const token = mediaToken(row.courseNumber, ctx.uid, dirs), from = base.keyPath.replace(/\/?$/, '/');
        content.mediaBaseUrl = `${config.publicUrl}/api/media/${token}/${base.keyPath}`;
        content.mediaFiles = Object.fromEntries(inFolder.filter((k) => k.startsWith(from)).map((k) => [k.slice(from.length), signed.get(k)]));
      }
    } else {
      if (content.curriculum) content.curriculum = lockQuizzes(rewrite(content.curriculum, null));
      if (content.courseMaterials) content.courseMaterials = rewrite(content.courseMaterials, null);
      if (content.mediaBaseUrl) content.mediaBaseUrl = '';
    }
    return { ...row, content };
  }
  async function viewRows(rows, ctx) {
    if (!rows || !rows.length) return rows;
    const [can, map] = await Promise.all([watchable(ctx), coverMap()]);
    // the public page's fields are for Admin → Courses; the portal itself does not show them
    const own = (r) => (can === 'all' || !r || !r.content ? r : { ...r, content: Object.fromEntries(Object.entries(r.content).filter(([k]) => !COURSE_PAGE_FIELDS.includes(k))) });
    const early = (r) => can !== 'all' && r && can.get(String(r.courseNumber)); // this learner does not wait for the start date
    const dated = (r) => { if (r && r.content && early(r)) return { ...r, content: { ...r.content, learningStartsOn: '' } }; const day = r && r.content && startDay(r.courseNumber, r.content.learningStartsOn); return day ? { ...r, content: { ...r.content, learningStartsOn: day } } : r; };
    return Promise.all(rows.map(async (r) => viewRow(await imageLink(dated(own(r)), map), can, ctx)));
  }

  // Course pictures, in this order:
  //   1. coverImage is an S3 address in our bucket
  //   2. a file in the S3 folder "course-image/" named after the course title or number ("Game Development.jpg",
  //      "20.jpg"; Admin uploads go to "<number>.jpg"). Two of them: the newest wins
  //   3. coverImage stored inside the course (data:image/…;base64)
  // 1 and 2 become a direct signed S3 link (the bucket stays private; the browser loads the photo straight from AWS).
  // 3 becomes a link to /api/course-image/<id>?v=<version> on the site, so the list stays small.
  const IMG = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
  const IMG_LINK = /^(?:https?:\/\/[^/]+)?\/api\/course-image\/(\d+)(?:\?.*)?$/;
  const PIC = /\.(jpe?g|png|webp|gif)$/i;
  const hashOf = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
  // "IoT Applications (ESP32)" and "iot applications esp32" are the same name
  const nameKey = (v) => String(v || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const folder = () => (config.aws.coverFolder || 'course-image') + '/';
  // the files in course-image/, read again after a minute (or at once after an Admin upload): name → newest file
  let covers = null;
  async function coverMap() {
    if (covers && Date.now() - covers.at < 60000) return covers.map;
    const map = new Map();
    try {
      for (const o of await s3.list(folder())) {
        const name = o.key.slice(folder().length);
        if (!name || name.includes('/') || !PIC.test(name)) continue;
        const k = nameKey(name.replace(PIC, ''));
        if (k && (!map.has(k) || map.get(k).lastModified < o.lastModified)) map.set(k, o);
      }
    } catch (e) { console.error('[course-image] could not list S3 ' + folder() + ': ' + (e && e.message)); if (covers) return covers.map; }
    covers = { at: Date.now(), map, open: await openToAll(map) };
    return map;
  }
  const forgetCovers = () => { covers = null; };
  // course-image/ made public in S3: its photos are shown by their plain address (no expiry, cached by browsers).
  // Checked with one photo each time the folder is read; not public → signed links.
  async function openToAll(map) {
    const first = map.values().next().value;
    if (!first) return false;
    try { const r = await fetch(s3.urlOf(first.key), { method: 'HEAD', signal: AbortSignal.timeout(4000) }); return r.ok; } catch { return false; }
  }
  // { keyPath, v } of a course's picture in S3, or null
  function s3Cover(courseNumber, title, coverImage, map) {
    const own = typeof coverImage === 'string' && s3.parse(coverImage);
    if (own) return { keyPath: own.keyPath, v: hashOf(coverImage) };
    if (!map) return null;
    const hits = [map.get(nameKey(title)), map.get(String(courseNumber))].filter(Boolean).sort((a, b) => b.lastModified - a.lastModified);
    return hits[0] ? { keyPath: s3.parse(s3.urlOf(hits[0].key)).keyPath, v: (hits[0].etag || '').slice(0, 12) || String(hits[0].lastModified) } : null;
  }
  const linkOf = (n, v) => `${config.publicUrl}/api/course-image/${n}?v=${v}`;
  // a course row ({ courseNumber, content }) with its picture as a link; map = await coverMap() (without it: no S3 files)
  const s3Link = async (hit) => covers && covers.open && keyOf(hit.keyPath).startsWith(folder()) ? s3.urlOf(keyOf(hit.keyPath)) : (await sign([hit.keyPath])).get(hit.keyPath);
  async function imageLink(row, map) {
    const c = row && row.content;
    if (!c) return row;
    const img = c.coverImage, hit = s3Cover(row.courseNumber, c.title, img, map);
    if (hit) return { ...row, content: { ...c, coverImage: await s3Link(hit) } };
    if (typeof img !== 'string' || !/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(img)) return row;
    return { ...row, content: { ...c, coverImage: linkOf(row.courseNumber, hashOf(img)) } };
  }
  // the website's link to a course picture ({ courseNumber, title, coverImage }), or '' / the stored address
  async function coverLink(c) {
    const hit = s3Cover(c.courseNumber, c.title, c.coverImage, await coverMap());
    if (hit) return s3Link(hit);
    const img = c.coverImage || '';
    return img.startsWith('data:image/') ? linkOf(c.courseNumber, hashOf(img)) : img;
  }
  // GET /api/course-image/<id>: { redirect } to the picture in S3, the stored picture ({ type, body, etag }), or 404
  async function image(id) {
    if (!/^\d{1,9}$/.test(String(id))) throw new ApiError(404, 'No picture');
    const d = await Course.findOne({ courseNumber: +id, isDeleted: { $ne: true } }, { coverImage: 1, title: 1 }).lean();
    if (!d) throw new ApiError(404, 'No picture');
    const hit = s3Cover(+id, d.title, d.coverImage, await coverMap());
    if (hit) return { redirect: await s3.openUrl(hit.keyPath) };
    const m = typeof d.coverImage === 'string' && d.coverImage.match(IMG);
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
    const rows = await Course.find({ isDeleted: { $ne: true }, ...flagsOff('isHidden'), category: { $ne: 'Test' }, courseNumber: { $lt: 999000 }, ...PORTAL_COURSE },
      { _id: 0, courseNumber: 1, title: 1, category: 1, comingSoon: 1, learningStartsOn: 1 }).sort({ courseNumber: 1 }).lean();
    return rows.map(({ comingSoon, learningStartsOn, ...c }) => ({ ...c, ...(comingSoon ? { comingSoon: true } : {}),
      ...(hasStarted(c.courseNumber, learningStartsOn) ? {} : { learningStartsOn: startDay(c.courseNumber, learningStartsOn) }) }));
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
  // and signed S3 links back to the plain S3 address (the signature expires)
  const SIGNED = /(https:\/\/[a-z0-9.-]+\.s3[a-z0-9.-]*\.amazonaws\.com\/[^"?\s]*)\?[^"\s]*X-Amz-[^"\s]*/g;
  function toStored(data) {
    if (!data || typeof data !== 'object') return data;
    if ('mediaFiles' in data) { data = { ...data }; delete data.mediaFiles; } // made for each reader, never stored
    const s = JSON.stringify(data);
    if (!s.includes('/api/media/') && !s.includes('X-Amz-')) return data;
    return JSON.parse(s.replace(MEDIA_LINK, `https://${config.aws.bucket}.s3.${config.aws.region}.amazonaws.com/`).replace(SIGNED, '$1'));
  }

  return { watchable, viewRows, imageLink, coverMap, coverLink, forgetCovers, list, openMedia, toStored, image, restoreImages, restoreQuizzes };
}
