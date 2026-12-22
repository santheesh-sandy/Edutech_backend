// LearnerQuizResult → collection "learnerQuizResults": one document per learner per module quiz (score, answers, attempts).
// Kept apart from learnerProgress; split and joined in models/learner-progress-parts.js. enrollmentId, moduleId and the
// questions (title, options, the answer picked, the right answer) are added by the server (models/learner-enrollments.js).
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const learnerQuizResultSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },  // → users._id
  quizKey: String,          // course1_module3_quiz, course6_module2_quiz … (or the portal's own id for other quizzes)
  courseNumber: Number,     // from quizKey, when it has one
  moduleNumber: Number,
  isFinished: Boolean,      // false: restarted and not finished again
  score: Number,            // right answers in the last finished try (no score = restarted, not finished again)
  answers: [Mixed],         // the option picked for each question
  attempts: Number,         // times the learner restarted the quiz
  enrollmentId: ObjectId,   // → learnerEnrollments._id
  moduleId: ObjectId,       // → courseModules._id
  totalQuestions: Number,
  moduleTitle: String,
  shownOrder: Mixed,        // the order the portal showed a shuffled test in: { questionOrder, optionOrder } (saved by the portal)
  questions: [Mixed],       // [{ questionNumber, question, options, chosenOption, chosenAnswer, correctOption, correctAnswer, isCorrect }]
  isShuffled: Boolean,      // the module shows questions / options in a shuffled order: answers are as the learner saw them
  createdAt: Date,
  updatedAt: Date,
}, opts('learnerQuizResults'));
learnerQuizResultSchema.index({ userId: 1, quizKey: 1 });

export const LearnerQuizResult = model('LearnerQuizResult', learnerQuizResultSchema);
