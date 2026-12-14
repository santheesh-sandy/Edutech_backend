// Lessons from Amazon S3: files in a course's S3 folder that no lesson uses yet become lessons by themselves.
//   plan(n)        what would be added (Admin sees this first): each file, its module and lesson title
//   apply(n)       adds them (existing modules, lessons, titles, order and tests are never changed or removed)
//   setAuto(n, on) course.s3AutoSync: the server adds new files of that course every few minutes (startAuto)
// Where a file goes:
//   - its name or folder has a module number: "Module_02_…", "Module-02_Session-1_…", "M02-L01-P01_…", "Module 02/…"
//     → that module (a module that does not exist yet is added at the end as "Module 2")
//   - else → the module "More videos & slides" at the end
//   - videos (.mp4 .webm .mov .m4v) become video lessons, .pptx / .pdf / .docx / .xlsx document lessons
// The course folder is the one its lessons already use, else the S3 folder named like the course.
// Course 1 (lessons built from its folder by the portal, mediaBaseUrl) is left alone.
import { Course } from '../models/index.js';
import { splitParts, saveParts, withParts } from '../models/course-parts.js';
import { relinkCourse } from '../models/learner-enrollments.js';
import { ApiError } from '../utils/api-error.js';
import { keyOf } from './s3.service.js';

const VIDEO = /\.(mp4|m4v|webm|mov)$/i;
const FILE = /\.(mp4|m4v|webm|mov|pptx?|pdf|docx?|xlsx?)$/i;
export const EXTRA_MODULE = 'More videos & slides';
const nameKey = (v) => String(v || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

// "Module-02_Session-1_Password_Attacks.pptx" → 2 · "Videos/M03-L01-P02_x.mp4" → 3 · "1. Intro.mp4" → null
export function moduleOf(path) {
  const parts = String(path).split('/');
  for (const p of [...parts.slice(0, -1).reverse(), parts.at(-1)]) {
    const m = /(?:^|[^a-z0-9])(?:module|mod)[\s_-]*0*(\d{1,2})(?!\d)/i.exec(p) || /(?:^|[^a-z0-9])m0*(\d{1,2})[\s_-]*[lsp]\d/i.exec(p);
    if (m && +m[1] > 0) return +m[1];
  }
  return null;
}
// "Module-01_Session-1_Cyber-Foundations-and-DigiLocker.pptx" → "Cyber Foundations and DigiLocker"
export function titleOf(path) {
  const raw = String(path).split('/').pop().replace(FILE, '').replace(/\.pptx?$/i, '');
  let t = raw.replace(/^(?:module|mod)[\s_-]*\d+[\s_-]*/i, '').replace(/^m\d+[\s_-]*[ls]\d+(?:[\s_-]*p\d+)?[\s_-]*/i, '')
    .replace(/^(?:session|lesson|part)[\s_-]*\d+[\s_-]*/i, '').replace(/^\d+\s*[.)_-]\s*/, '')
    .replace(/_+/g, ' ').replace(/(?<=\p{L})-(?=\p{L})/gu, ' ').replace(/Part\s*(\d)/i, 'Part $1').replace(/\s+/g, ' ').trim();
  if (!t) t = raw.replace(/_+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}
// every S3 key a course uses already (lessons, module videos, …)
function usedKeys(node, s3, out = new Set()) {
  if (typeof node === 'string') { const p = s3.parse(node); if (p) out.add(keyOf(p.keyPath)); }
  else if (Array.isArray(node)) node.forEach((x) => usedKeys(x, s3, out));
  else if (node && typeof node === 'object') Object.values(node).forEach((x) => usedKeys(x, s3, out));
  return out;
}

export function createCourseSyncService({ s3, data }) {
  async function courseOf(courseNumber) {
    const n = parseInt(courseNumber, 10);
    const d = n > 0 && await Course.findOne({ courseNumber: n, isDeleted: { $ne: true } }).lean();
    if (!d) throw new ApiError(404, 'No such course', 'not_found');
    return { n, doc: d, content: (await withParts([d]))[0] };
  }
  // the course's S3 folder: the one most of its files are in, else a top folder named like the course
  async function folderOf(content, all) {
    const count = new Map();
    for (const k of usedKeys(content.curriculum, s3)) { const f = k.split('/')[0]; count.set(f, (count.get(f) || 0) + 1); }
    if (count.size) return [...count].sort((a, b) => b[1] - a[1])[0][0];
    const want = nameKey(content.title), tops = [...new Set(all.map((k) => k.split('/')[0]))];
    return tops.find((t) => nameKey(t) === want) || tops.find((t) => want && nameKey(t) && (want.startsWith(nameKey(t)) || nameKey(t).startsWith(want))) || null;
  }

  async function plan(courseNumber) {
    if (!s3.configured) throw new ApiError(503, 'Amazon S3 is not set up on the server (AWS keys missing).', 's3_off');
    const { n, doc, content } = await courseOf(courseNumber);
    const base = { courseNumber: n, title: doc.title || '', auto: !!doc.s3AutoSync, folder: null, add: [] };
    if (doc.mediaBaseUrl) return { ...base, note: 'This course builds its lessons from its S3 folder already.' };
    const all = (await s3.list('')).map((o) => o.key).filter((k) => FILE.test(k) && !/^course-image\//.test(k));
    const folder = await folderOf(content, all);
    if (!folder) return { ...base, note: 'No S3 folder found for this course. Upload its files to a folder named like the course.' };
    const used = usedKeys(content.curriculum, s3);
    const mods = Array.isArray(content.curriculum) ? content.curriculum : [];
    const add = all.filter((k) => k.startsWith(folder + '/') && !used.has(k)).sort(natural).map((k) => {
      const rel = k.slice(folder.length + 1), m = moduleOf(rel);
      const inModule = m && m <= mods.length ? m : null;
      return { key: k, file: rel, type: VIDEO.test(k) ? 'video' : 'doc', title: titleOf(rel),
        moduleNumber: inModule || m || null, moduleTitle: inModule ? (mods[m - 1].title || 'Module ' + m) : m ? 'Module ' + m + ' (new)' : EXTRA_MODULE + (mods.some((x) => x.title === EXTRA_MODULE) ? '' : ' (new)') };
    });
    return { ...base, folder, add };
  }

  async function apply(courseNumber, who = 'Admin') {
    const p = await plan(courseNumber);
    if (!p.add.length) return { ...p, added: 0 };
    const { doc, content } = await courseOf(courseNumber);
    const cur = (Array.isArray(content.curriculum) ? content.curriculum : []).map((m) => ({ ...m, lessons: Array.isArray(m.lessons) ? [...m.lessons] : m.lessons }));
    const codes = new Set(cur.map((m) => m.moduleCode));
    const newModule = (title) => {
      let i = cur.length + 1; while (codes.has('m' + i)) i++;
      codes.add('m' + i); cur.push({ moduleCode: 'm' + i, title, lessons: [] });
      return cur.at(-1);
    };
    const target = (f) => {
      if (f.moduleNumber && f.moduleNumber <= cur.length && !f.moduleTitle.endsWith('(new)')) return cur[f.moduleNumber - 1];
      const title = f.moduleNumber ? 'Module ' + f.moduleNumber : EXTRA_MODULE;
      return cur.find((m) => m.title === title) || newModule(title);
    };
    // modules named by a number come before "More videos & slides"
    const numbered = p.add.filter((x) => x.moduleNumber).sort((a, b) => a.moduleNumber - b.moduleNumber || natural(a.key, b.key));
    for (const f of [...numbered, ...p.add.filter((x) => !x.moduleNumber)]) {
      const m = target(f);
      if (!Array.isArray(m.lessons)) m.lessons = [];
      const nums = m.lessons.map((l) => +(/s(\d+)$/.exec(l.lessonCode || '') || [])[1] || 0);
      m.lessons.push({ lessonCode: m.moduleCode + 's' + (Math.max(m.lessons.length, ...nums) + 1), type: f.type, title: f.title, duration: '', fileUrl: s3.urlOf(f.key), text: '' });
    }
    const { course, parts } = splitParts({ ...content, curriculum: cur }, doc._id, doc.courseNumber);
    await Course.collection.updateOne({ _id: doc._id }, { $set: { moduleCount: course.moduleCount, updatedAt: new Date(), lastS3Sync: { at: new Date(), by: who, added: p.add.length } } });
    await saveParts(doc._id, parts);
    relinkCourse(doc.courseNumber).catch(() => {});
    if (data && data.forgetCourses) data.forgetCourses();
    return { ...p, added: p.add.length };
  }

  async function setAuto(courseNumber, on) {
    const { doc } = await courseOf(courseNumber);
    await Course.updateOne({ _id: doc._id }, { $set: { s3AutoSync: !!on } });
    return { courseNumber: doc.courseNumber, auto: !!on };
  }

  // every few minutes: courses with s3AutoSync get their new S3 files
  function startAuto(minutes = 10, log = console.log) {
    const run = async () => {
      try {
        for (const c of await Course.find({ s3AutoSync: true, isDeleted: { $ne: true } }, { courseNumber: 1 }).lean()) {
          const r = await apply(c.courseNumber, 'automatic').catch((e) => ({ error: e.message }));
          if (r.added) log(`[s3-sync] course ${c.courseNumber}: ${r.added} new lesson(s) from S3 ${r.folder}/`);
          else if (r.error) log(`[s3-sync] course ${c.courseNumber}: ${r.error}`);
        }
      } catch (e) { log('[s3-sync] ' + (e && e.message)); }
    };
    const t = setInterval(run, Math.max(1, minutes) * 60000);
    t.unref();
    return t;
  }

  return { plan, apply, setAuto, startAuto };
}
