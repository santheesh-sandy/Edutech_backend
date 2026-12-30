// LearnerQuestion → collection "learnerQuestions": learners' doubts and staff answers.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const learnerQuestionSchema = new mongoose.Schema({
  questionNumber: { type: Number, unique: true },
  userId: ObjectId,
  courseName: String,
  question: String,
  askedFrom: String,             // chat | lms
  askedAt: Date,
  answerText: String,
  answeredBy: ObjectId,
  answeredAt: Date,
}, opts('learnerQuestions'));
learnerQuestionSchema.index({ userId: 1, askedAt: -1 });
learnerQuestionSchema.index({ askedAt: -1 });

export const LearnerQuestion = model('LearnerQuestion', learnerQuestionSchema);
