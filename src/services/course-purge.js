// Admin → Courses → "Delete forever" (DELETE /rest/v1/course-catalog { ids }): the course and everything that belongs
// to it is erased, in every place it is stored:
//   courses                   the course document is deleted. A built-in course (its outline is also in the portal's
//                             code) becomes a small "deleted" marker (courseNumber, isDeleted, dates) instead, so the
//                             portal does not show it again from its code
//   courseModules, courseLessons, courseQuizQuestions, courseCapstoneProjects   all its parts
//   courseFileUploads         the upload records of the files Admin uploaded for it, and those files in Amazon S3
//   courseMediaFiles (GridFS) its files under c<courseNumber>/
// Refused while a learner is enrolled (their progress and certificate point to the course): use Remove (hide) then.
// Marking a course isDeleted through a save (PUT) still keeps its content, so a course can be restored.
import { Course, CourseMediaFile, LearnerEnrollment } from '../models/index.js';
import { COURSE_RECORD_FIELDS } from '../models/course.model.js';
import { removeParts } from '../models/course-parts.js';
import { bucket } from '../config/database.js';
import { ApiError } from '../utils/api-error.js';

export const KEPT_ROWS = [999998, 999999]; // hackathons and job listings are stored as course rows: never erased
const MARKER = ['_id', 'courseNumber', 'courseType', 'isBuiltIn', 'createdAt'];

export function createCoursePurge({ s3 } = {}) {
  // courses (documents) → erase their content; returns what was removed
  async function purge(docs, uid) {
    const nums = docs.map((d) => d.courseNumber).filter((n) => n != null);
    if (nums.some((n) => KEPT_ROWS.includes(n))) throw new ApiError(400, 'Job listings and hackathons cannot be deleted here.', 'kept_row');
    const enrolled = await LearnerEnrollment.countDocuments({ courseNumber: { $in: nums } });
    if (enrolled) throw new ApiError(409, `${enrolled} learner${enrolled > 1 ? 's are' : ' is'} enrolled in this course, so it cannot be deleted forever. Use Remove to hide it; their progress stays.`, 'has_learners');
    const ids = docs.map((d) => d._id);
    await removeParts(ids);
    const files = await removeFiles(nums);
    const now = new Date().toISOString();
    for (const d of docs) {
      // a course added in Admin: the document goes too (browsers drop a course the server no longer lists)
      if (!d.isBuiltIn) { await Course.collection.deleteOne({ _id: d._id }); continue; }
      const unset = Object.fromEntries(Object.keys(d).filter((k) => !MARKER.includes(k)).map((k) => [k, '']));
      await Course.collection.updateOne({ _id: d._id }, { $unset: unset });
      await Course.collection.updateOne({ _id: d._id }, { $set: { isDeleted: true, deletedForever: true, updatedAt: now, ...(uid ? { updatedBy: uid } : {}) } });
    }
    return files;
  }
  // the files uploaded for these courses: S3 objects (unless another course's upload uses the same object) and GridFS
  async function removeFiles(nums) {
    const ups = await CourseMediaFile.find({ courseNumber: { $in: nums } }, { s3Key: 1 }).lean();
    const keys = [...new Set(ups.map((u) => u.s3Key).filter(Boolean))];
    const shared = new Set((await CourseMediaFile.find({ s3Key: { $in: keys }, courseNumber: { $nin: nums } }, { s3Key: 1 }).lean()).map((u) => u.s3Key));
    const mine = keys.filter((k) => !shared.has(k));
    let failed = [];
    if (mine.length && s3 && s3.remove) {
      try { failed = await s3.remove(mine); } catch (e) { failed = mine; console.warn('[course delete] S3 files not removed:', e.message); }
    }
    // records of files still in S3 (could not be removed) are kept, so they can be found and removed later
    await CourseMediaFile.deleteMany({ courseNumber: { $in: nums }, s3Key: { $nin: failed } });
    let gridfs = 0;
    const b = bucket('course-media');
    for (const n of nums) {
      for (const f of await b.find({ filename: { $regex: '^c' + n + '/' } }).toArray()) { await b.delete(f._id); gridfs++; }
    }
    return { s3: mine.length - failed.length, s3Failed: failed.length, gridfs };
  }
  return { purge };
}
