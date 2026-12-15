// Staff add, change and remove the Google and job role program pages (/api/admin/website/courses, used by Admin → Courses).
// Saved changes show on the website within a minute (the public answers are cached for 60 seconds).
// The portal's own courses, with their public pages, are saved through /rest/v1/course-catalog.
import { Course } from '../models/index.js';
import { PAGE_ONLY_TYPES, FIRST_PAGE_ONLY_NUMBER } from '../models/course.model.js';
import { ApiError } from '../utils/api-error.js';
import { removeParts } from '../models/course-parts.js';
import { toObjectId } from '../utils/ids.js';

const ONLY = { courseType: { $in: PAGE_ONLY_TYPES } }; // the courses this API may touch
const SERVER_FIELDS = ['id', '_id', 'createdAt', 'updatedAt', 'updatedBy', 'courseNumber'];
const view = ({ _id, ...d }) => ({ id: String(_id), ...d });

export function createWebsiteAdminService() {
  const idOf = (id) => { const x = toObjectId(id); if (!x) throw new ApiError(404, 'Not found'); return x; };
  // what the browser may set: everything except ids and the fields the server fills in
  const clean = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Send the fields as a JSON object');
    const d = Object.fromEntries(Object.entries(body).filter(([k]) => !SERVER_FIELDS.includes(k)));
    if (Object.keys(d).some((k) => k.startsWith('$') || k.includes('.'))) throw new ApiError(400, 'Field names cannot contain "$" or "."');
    return d;
  };
  // a program page: what it must have, and an address no other course uses
  async function checkCourse(d, id) {
    const bad = (m) => { throw new ApiError(400, m, 'validation_failed'); };
    if ((!id || 'courseType' in d) && !PAGE_ONLY_TYPES.includes(d.courseType)) bad('courseType must be google or jobRole');
    if ((!id || 'title' in d) && !String(d.title || '').trim()) bad('Add a title');
    if (!id || 'slug' in d) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(String(d.slug || ''))) bad('The page address can have small letters, numbers and dashes only');
      if (await Course.exists({ ...(id ? { _id: { $ne: id } } : {}), $or: [{ slug: d.slug }, { slugAliases: d.slug }] })) throw new ApiError(409, 'Another course already uses this page address', 'slug_taken');
    }
  }
  async function nextPageNumber() {
    const last = await Course.findOne(ONLY, { courseNumber: 1 }).sort({ courseNumber: -1 }).lean();
    return Math.max(last ? last.courseNumber + 1 : 0, FIRST_PAGE_ONLY_NUMBER);
  }
  const readable = (e) => {
    if (e && e.name === 'ValidationError') throw new ApiError(400, Object.values(e.errors).map((x) => x.message).join(' '), 'validation_failed');
    if (e && e.name === 'CastError') throw new ApiError(400, `"${e.path}" has the wrong type`, 'validation_failed');
    if (e && e.code === 11000) throw new ApiError(409, 'An entry with this key already exists', '23505');
    throw e;
  };

  return {
    async list(q) {
      const where = { $and: [ONLY, typeof q.courseType === 'string' && q.courseType ? { courseType: q.courseType } : {}] };
      const size = Math.min(Math.max(parseInt(q.size, 10) || 20, 1), 100), page = Math.max(parseInt(q.page, 10) || 1, 1);
      const [rows, totalItems] = await Promise.all([Course.find(where).sort({ sortOrder: 1, _id: 1 }).skip((page - 1) * size).limit(size).lean(), Course.countDocuments(where)]);
      return { data: rows.map(view), pagination: { page, size, totalItems, totalPages: Math.ceil(totalItems / size) } };
    },
    async create(body, uid) {
      const now = new Date(), fields = clean(body);
      await checkCourse(fields);
      fields.courseNumber = await nextPageNumber(); fields.sortOrder ??= fields.courseNumber;
      const d = await Course.create({ ...fields, createdAt: now, updatedAt: now, updatedBy: toObjectId(uid) }).catch(readable);
      return view(d.toObject());
    },
    async update(id, body, uid) {
      const fields = clean(body);
      await checkCourse(fields, idOf(id));
      const set = { ...fields, updatedAt: new Date(), updatedBy: toObjectId(uid) };
      const d = await Course.findOneAndUpdate({ _id: idOf(id), ...ONLY }, { $set: set }, { returnDocument: 'after', runValidators: true }).lean().exec().catch(readable);
      if (!d) throw new ApiError(404, 'Not found');
      return view(d);
    },
    async remove(id) {
      const r = await Course.deleteOne({ _id: idOf(id), ...ONLY });
      if (!r.deletedCount) throw new ApiError(404, 'Not found');
      await removeParts([idOf(id)]); // its modules, lessons, quiz questions and capstones go with it
    },
  };
}
