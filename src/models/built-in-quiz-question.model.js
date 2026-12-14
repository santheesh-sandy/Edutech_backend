// BuiltInQuizQuestion → collection "builtInQuizQuestions": module test questions written in the portal's own code (the
// IT Network System Administrator course, course 1), not in Admin → Courses. One document per question.
// Loaded from data/built-in-quizzes.json by `npm run setup` (loadBuiltInQuizzes); quiz results of these tests show each
// question with the answer picked (learnerQuizResults.questions).
import mongoose from 'mongoose';
import { readFile } from 'node:fs/promises';
import { opts, model } from './model-base.js';

const builtInQuizQuestionSchema = new mongoose.Schema({
  courseNumber: Number,
  moduleNumber: Number,
  quizKey: String,              // course1_module3_quiz, as in learnerQuizResults
  moduleTitle: String,
  questionNumber: Number,
  question: String,
  options: [String],
  correctOption: Number,        // index in options
}, opts('builtInQuizQuestions'));
builtInQuizQuestionSchema.index({ quizKey: 1, questionNumber: 1 }, { unique: true });

export const BuiltInQuizQuestion = model('BuiltInQuizQuestion', builtInQuizQuestionSchema);

// data/built-in-quizzes.json → builtInQuizQuestions (replaced when the questions changed); how many questions
export async function loadBuiltInQuizzes(file = new URL('../../data/built-in-quizzes.json', import.meta.url)) {
  let list;
  try { list = JSON.parse(await readFile(file, 'utf8')); } catch { return 0; }
  const docs = list.flatMap((m) => (m.questions || []).map((q) => ({ courseNumber: m.courseNumber, moduleNumber: m.moduleNumber, quizKey: m.quizKey, moduleTitle: m.moduleTitle, ...q })));
  const now = (await BuiltInQuizQuestion.collection.find({}, { projection: { _id: 0 } }).sort({ quizKey: 1, questionNumber: 1 }).toArray());
  const key = (a) => JSON.stringify(a.map((d) => [d.quizKey, d.questionNumber, d.question, d.options, d.correctOption, d.moduleTitle]).sort());
  if (key(now) === key(docs)) return 0;
  await BuiltInQuizQuestion.collection.deleteMany({});
  if (docs.length) await BuiltInQuizQuestion.collection.insertMany(docs);
  return docs.length;
}
