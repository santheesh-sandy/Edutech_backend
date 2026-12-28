// CourseModule → collection "courseModules": modules of a course, in order (one document each).
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const courseModuleSchema = new mongoose.Schema({
  courseId: { type: ObjectId, index: true },  // → courses._id
  courseNumber: Number,
  moduleNumber: Number,
  moduleCode: String,           // the portal's module id (m1, m2 …)
  title: String,
  lessonCount: Number,          // null = the module has no lesson list
  quizQuestionCount: Number,    // null = the module has no quiz
  materialCount: Number,        // null = the module has no files of its own (courseModuleMaterials)
  explanation: String,          // shown at the start of the module
  explanationVideoUrl: String, explanationVideoTitle: String, explanationVideoDuration: String,
  explanationVideoCode: String, // the portal's lesson ids of the explanation video and the quiz (course 1)
  quizCode: String,
  passMarkPercent: Number,      // empty = 60
  shuffleQuestions: Mixed, shuffleOptions: Mixed,   // 1 = each learner gets their own order
  isPractical: Mixed,           // 1 = a practical module (MIRP)
}, opts('courseModules'));

export const CourseModule = model('CourseModule', courseModuleSchema);
