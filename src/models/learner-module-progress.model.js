// LearnerModuleProgress → collection "learnerModuleProgress": one document per learner per module of an enrolled course.
// Worked out by the server from the enrolment's completedLessons each time they change (models/learner-enrollments.js).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const learnerModuleProgressSchema = new mongoose.Schema({
  userId: ObjectId,             // → users._id
  enrollmentId: ObjectId,       // → learnerEnrollments._id
  courseNumber: Number,
  moduleId: ObjectId,           // → courseModules._id
  moduleNumber: Number,
  moduleTitle: String,
  lessonsDone: Number,
  lessonsTotal: Number,
  hasQuiz: Boolean,
  quizPassed: Boolean,
  progressPercent: Number,      // 0–100 (a passed module test = 100)
  createdAt: Date,
  updatedAt: Date,
}, opts('learnerModuleProgress'));
learnerModuleProgressSchema.index({ enrollmentId: 1, moduleNumber: 1 }, { unique: true });
learnerModuleProgressSchema.index({ userId: 1 });

export const LearnerModuleProgress = model('LearnerModuleProgress', learnerModuleProgressSchema);
