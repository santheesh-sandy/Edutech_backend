// CourseQuizQuestion → collection "courseQuizQuestions": quiz questions at the end of a module, in order (one document each).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const courseQuizQuestionSchema = new mongoose.Schema({
  courseId: { type: ObjectId, index: true },  // → courses._id
  courseNumber: Number,
  moduleId: { type: ObjectId, index: true },  // → courseModules._id
  questionNumber: Number,
  question: String,
  options: [String],
  correctOption: Number         // index in options,
}, opts('courseQuizQuestions'));

export const CourseQuizQuestion = model('CourseQuizQuestion', courseQuizQuestionSchema);
