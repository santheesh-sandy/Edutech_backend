// CourseLesson → collection "courseLessons": lessons (videos, slides, documents) of a module, in order (one document each).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const courseLessonSchema = new mongoose.Schema({
  courseId: { type: ObjectId, index: true },  // → courses._id
  courseNumber: Number,
  moduleId: { type: ObjectId, index: true },  // → courseModules._id
  lessonNumber: Number,
  lessonCode: String,           // the portal's lesson id (m1s1 …)
  type: String,                 // doc | video | pdf …
  title: String,
  duration: String,
  fileUrl: String,              // S3 address
  text: String,
  alternateUrl: String,
}, opts('courseLessons'));

export const CourseLesson = model('CourseLesson', courseLessonSchema);
