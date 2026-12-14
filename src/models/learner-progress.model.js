// LearnerProgress → collection "learnerProgress": a learner's enrolments and course progress (one per user).
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const learnerProgressSchema = new mongoose.Schema({
  userId: { type: ObjectId, unique: true },
  // [{ courseNumber, transactionId, invoiceNumber, enrolledOn, amountPaid, listPrice, couponCode, paymentMethod,
  //    completedLessons: [lesson ids], billing: {…} }]
  enrollments: { type: [Mixed], default: [] },
  lmsData: { type: Mixed, default: {} },   // the learning portal's own saved state (quiz answers, tasks …)
  updatedAt: Date,
}, opts('learnerProgress'));
// enrolments are kept in learnerEnrollments (models/learner-enrollments.js); this list is only read until npm run setup moves it

export const LearnerProgress = model('LearnerProgress', learnerProgressSchema);
