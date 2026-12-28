// Admin uploads of course videos and documents to Amazon S3, by course and module (staff only).
//   start()   a record in courseFileUploads + a signed link the browser PUTs the file to (straight to S3)
//   receive() the same file sent through the backend instead (the browser could not reach S3: bucket CORS), streamed on
//   finish()  checks the file is in S3 with the right size → status "uploaded"; the lesson keeps fileUrl
//   list()    the uploads of a course
// A course photo (part "cover") goes to course-image/<course number>.jpg: course.service shows it as the course picture.
// Learners never get the S3 address itself: course.service turns it into short-lived /api/media links for enrolled
// learners and staff only.
import { Course, CourseMediaFile } from '../models/index.js';
import { ApiError } from '../utils/api-error.js';
import { toObjectId, isObjectIdText } from '../utils/ids.js';

const VIDEO = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg', ogg: 'video/ogg' };
const DOCS = { pdf: 'application/pdf', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const ZIPS = { zip: 'application/zip' };   // a course material may also be a .zip (lab files, code), downloaded by the learner
// material = a file for the whole course · module-material = a file of one module · lesson-material = a file of one lesson; all may also be a .zip or a picture
const PARTS = ['lesson', 'module-video', 'material', 'module-material', 'lesson-material', 'cover'];
const PICS = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
// one folder or file name in S3: no slashes or odd characters
const seg = (v, max = 80) => String(v || '').normalize('NFKC').replace(/[\\/\u0000-\u001f<>:"|?*#%{}^~[\]`]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
const two = (n) => String(n).padStart(2, '0');
const stamp = (d) => d.getUTCFullYear() + two(d.getUTCMonth() + 1) + two(d.getUTCDate()) + '-' + two(d.getUTCHours()) + two(d.getUTCMinutes()) + two(d.getUTCSeconds());
const fileOf = (name) => { const n = seg(name, 120).replace(/\s+/g, '-'); return n || 'file'; };

export function createCourseMediaService({ config, s3, courses }) {
  const maxBytes = () => (config.aws.maxUploadMB || 4096) * 1048576;

  // the folder this course's files are in: the one its other S3 files use, else its title
  async function courseFolder(courseNumber, title) {
    const c = await Course.collection.findOne({ courseNumber }, { projection: { title: 1, mediaBaseUrl: 1 } });
    const fromUrl = (u) => { const p = s3.parse(u); return p ? p.keyPath.split('/')[0] : null; };
    let folder = c && c.mediaBaseUrl ? fromUrl(c.mediaBaseUrl) : null;
    if (!folder && c) {
      const l = await Course.db.collection('courseLessons').findOne({ courseId: c._id, fileUrl: { $regex: '^https://' + s3.bucket.replace(/\./g, '\\.') + '\\.s3' } }, { projection: { fileUrl: 1 } });
      folder = l ? fromUrl(l.fileUrl) : null;
    }
    const decoded = folder ? decodeURIComponent(folder.replace(/\+/g, '%20')) : null;
    return { folder: seg(decoded || (c && c.title) || title || ('Course ' + courseNumber)), title: (c && c.title) || title || '' };
  }

  async function start(ctx, b) {
    if (!s3.configured) throw new ApiError(503, 'Amazon S3 is not set up on the server (AWS keys missing).', 's3_off');
    const courseNumber = parseInt(b.courseNumber, 10), part = PARTS.includes(b.part) ? b.part : 'lesson';
    if (!(courseNumber > 0)) throw new ApiError(400, 'Which course is this file for?', 'bad_request');
    if (part === 'cover') return startCover(ctx, courseNumber, b);
    const isMaterial = part === 'material' || part === 'module-material' || part === 'lesson-material';
    const moduleNumber = part === 'material' ? null : parseInt(b.moduleNumber, 10);
    if (part !== 'material' && !(moduleNumber > 0)) throw new ApiError(400, 'Which module is this file for?', 'bad_request');
    const lessonNumber = part === 'lesson' || part === 'lesson-material' ? parseInt(b.lessonNumber, 10) || null : null;
    if (part === 'lesson-material' && !(lessonNumber > 0)) throw new ApiError(400, 'Which lesson is this file for?', 'bad_request');
    const ext = (/\.([a-z0-9]+)$/i.exec(String(b.fileName || '')) || [])[1]?.toLowerCase() || '';
    const kind = VIDEO[ext] ? 'video' : DOCS[ext] ? 'document' : isMaterial && ZIPS[ext] ? 'archive' : isMaterial && PICS[ext] ? 'image' : null;
    if (!kind || (part === 'module-video' && kind !== 'video')) throw new ApiError(400, part === 'module-video' ? 'Upload a video (.mp4, .webm or .mov).' : 'Upload a video (.mp4, .webm, .mov) or a .pdf / .pptx / .docx / .xlsx' + (isMaterial ? ' / .zip / .jpg / .png' : '') + ' file.', 'bad_type');
    const size = +b.size;
    if (!(size > 0)) throw new ApiError(400, 'The file is empty.', 'bad_request');
    if (size > maxBytes()) throw new ApiError(413, `The file is larger than ${config.aws.maxUploadMB} MB.`, 'too_large');
    const contentType = VIDEO[ext] || DOCS[ext] || ZIPS[ext] || PICS[ext];
    const { folder, title } = await courseFolder(courseNumber, b.courseTitle);
    const now = new Date();
    const where = part === 'material' ? 'materials' : `Module ${two(moduleNumber)}/${part === 'lesson-material' ? `Lesson ${two(lessonNumber)}/materials` : isMaterial ? 'materials' : kind === 'video' ? 'videos' : 'documents'}`;
    const s3Key = `${folder}/${where}/${stamp(now)}-${part === 'module-video' ? 'explanation-' : ''}${fileOf(b.fileName)}`;
    const doc = { courseNumber, courseTitle: title, moduleNumber, lessonNumber, part, kind, fileName: seg(b.fileName, 200), contentType, size,
      s3Key, fileUrl: s3.urlOf(s3Key), status: 'uploading', via: 'direct', uploadedBy: toObjectId(ctx.uid), uploadedByEmail: ctx.email || null, createdAt: now };
    const { insertedId } = await CourseMediaFile.collection.insertOne(doc);
    return { id: String(insertedId), s3Key, fileUrl: doc.fileUrl, contentType, uploadUrl: await s3.uploadUrl(s3Key, contentType) };
  }

  // the course photo: always <folder>/<course number>.<ext>, so a new upload replaces the old one
  async function startCover(ctx, courseNumber, b) {
    const ext = (/\.([a-z0-9]+)$/i.exec(String(b.fileName || '')) || [])[1]?.toLowerCase() || '';
    if (!PICS[ext]) throw new ApiError(400, 'Upload a .jpg, .png or .webp picture.', 'bad_type');
    const size = +b.size;
    if (!(size > 0)) throw new ApiError(400, 'The file is empty.', 'bad_request');
    if (size > 5 * 1048576) throw new ApiError(413, 'The picture is larger than 5 MB.', 'too_large');
    const c = await Course.collection.findOne({ courseNumber }, { projection: { title: 1 } });
    const now = new Date(), contentType = PICS[ext];
    const s3Key = `${config.aws.coverFolder || 'course-image'}/${courseNumber}.${ext === 'jpeg' ? 'jpg' : ext}`;
    const doc = { courseNumber, courseTitle: (c && c.title) || seg(b.courseTitle) || '', moduleNumber: null, lessonNumber: null, part: 'cover', kind: 'image', fileName: seg(b.fileName, 200), contentType, size,
      s3Key, fileUrl: s3.urlOf(s3Key), status: 'uploading', via: 'direct', uploadedBy: toObjectId(ctx.uid), uploadedByEmail: ctx.email || null, createdAt: now };
    const { insertedId } = await CourseMediaFile.collection.insertOne(doc);
    return { id: String(insertedId), s3Key, fileUrl: doc.fileUrl, contentType, uploadUrl: await s3.uploadUrl(s3Key, contentType) };
  }

  async function fileOfId(id) {
    if (!isObjectIdText(id)) throw new ApiError(404, 'No such upload', 'not_found');
    const d = await CourseMediaFile.collection.findOne({ _id: toObjectId(id) });
    if (!d) throw new ApiError(404, 'No such upload', 'not_found');
    return d;
  }

  // the file through the backend: req is the raw body stream (not read into memory)
  async function receive(id, req) {
    const d = await fileOfId(id);
    if (d.status === 'uploaded') return finish(id);
    const len = +req.headers['content-length'];
    if (len !== d.size) throw new ApiError(400, 'The file size does not match the upload that was started.', 'bad_size');
    await CourseMediaFile.collection.updateOne({ _id: d._id }, { $set: { via: 'server' } });
    try { await s3.put(d.s3Key, req, len, d.contentType); }
    catch (e) {
      await CourseMediaFile.collection.updateOne({ _id: d._id }, { $set: { status: 'failed', error: String(e && e.message || e).slice(0, 300) } });
      throw new ApiError(502, 'Amazon S3 did not accept the file: ' + String(e && e.message || e).slice(0, 200), 's3_put');
    }
    return finish(id);
  }

  async function finish(id) {
    const d = await fileOfId(id);
    const got = await s3.head(d.s3Key);
    if (!got || got.size !== d.size) {
      await CourseMediaFile.collection.updateOne({ _id: d._id }, { $set: { status: 'failed', error: got ? `size ${got.size} instead of ${d.size}` : 'not found in S3' } });
      throw new ApiError(409, 'The file did not arrive in Amazon S3 completely. Please upload it again.', 'not_uploaded');
    }
    await CourseMediaFile.collection.updateOne({ _id: d._id }, { $set: { status: 'uploaded', uploadedAt: d.uploadedAt || new Date() }, $unset: { error: '' } });
    const out = { id: String(d._id), status: 'uploaded', fileUrl: d.fileUrl, s3Key: d.s3Key, size: d.size };
    // a course photo: shown at once (the list of course-image/ files is read again), at its new link
    if (d.part === 'cover') { if (courses) courses.forgetCovers(); out.imageUrl = `${config.publicUrl}/api/course-image/${d.courseNumber}?v=${Date.now().toString(36)}`; }
    return out;
  }

  async function list(q = {}) {
    const f = {};
    if (q.courseNumber) f.courseNumber = parseInt(q.courseNumber, 10);
    const rows = await CourseMediaFile.collection.find(f).sort({ createdAt: -1 }).limit(300).toArray();
    return { data: rows.map(({ _id, ...r }) => ({ id: String(_id), ...r, uploadedBy: r.uploadedBy ? String(r.uploadedBy) : null })) };
  }

  return { start, receive, finish, list };
}
