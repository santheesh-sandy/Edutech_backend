// CourseMediaFile → collection "courseFileUploads": every file Admin uploaded for a course (videos, slides, documents),
// one document each, with where it is in Amazon S3. Folders in the bucket:
//   <course folder>/Module 01/videos/<date>-<file>       a lesson video or the module's explanation video
//   <course folder>/Module 01/documents/<date>-<file>    lesson slides / documents
//   <course folder>/Module 01/materials/<date>-<file>    extra files of that module
//   <course folder>/Module 01/Lesson 02/materials/<date>-<file>  extra files of that lesson
//   <course folder>/materials/<date>-<file>             course materials (whole course)
// <course folder> is the folder the course's other S3 files are in (e.g. "PCB Design"), else the course title.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const courseMediaFileSchema = new mongoose.Schema({
  courseNumber: Number,
  courseTitle: String,
  moduleNumber: Number,          // null for course materials
  lessonNumber: Number,          // null for a module explanation video, a module or course material
  part: String,                  // lesson | module-video | material (whole course) | module-material | lesson-material | cover
  kind: String,                  // video | document | archive (a .zip material) | image
  fileName: String,              // as on the admin's computer
  contentType: String,
  size: Number,                  // bytes
  s3Key: String,                 // the object key in the bucket
  fileUrl: String,               // https://<bucket>.s3.<region>.amazonaws.com/… (saved in the lesson; learners get short-lived links)
  status: String,                // uploading | uploaded | failed
  via: String,                   // direct (browser → S3) | server (browser → backend → S3)
  error: String,
  uploadedBy: ObjectId,          // → users._id (staff)
  uploadedByEmail: String,
  createdAt: Date,
  uploadedAt: Date,
}, opts('courseFileUploads'));
courseMediaFileSchema.index({ courseNumber: 1, moduleNumber: 1, createdAt: -1 });
courseMediaFileSchema.index({ s3Key: 1 });

export const CourseMediaFile = model('CourseMediaFile', courseMediaFileSchema);
