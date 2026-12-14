// CourseModule → collection "courseModules": modules of a course, in order (one document each).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const courseModuleSchema = new mongoose.Schema({
  courseId: { type: ObjectId, index: true },  // → courses._id
  courseNumber: Number,
  moduleNumber: Number,
  moduleCode: String,           // the portal's module id (m1, m2 …)
  title: String,
  lessonCount: Number,          // null = the module has no lesson list
  quizQuestionCount: Number,    // null = the module has no quiz,
}, opts('courseModules'));

export const CourseModule = model('CourseModule', courseModuleSchema);
