// The pre-assessment (after sign-in, before the dashboard). Every document is flat: no objects inside, so each field
// is one column in Atlas / exports. A learner takes it once.
//   skillAssessments        one per learner: personal details, about the learner, overall result, recommendations
//   skillAssessmentScores   one per skill area the learner chose: score and level
//   skillAssessmentAnswers  one per question answered
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const skillAssessmentSchema = new mongoose.Schema({
  userId: { type: ObjectId, unique: true },     // one assessment per learner
  email: String,
  // personal details (step 1)
  fullName: String,
  phone: String,                  // 10 digits, without +91
  gender: String,
  city: String,
  state: String,
  qualification: String,
  institution: String,
  passingYear: Number,
  // about the learner (step 2)
  stage: String,                  // School / diploma student, College student …
  goal: String,
  hours: String,                  // hours a week for learning
  areas: [String],                // skill areas chosen (networking, cyber …), at most 3
  // the result
  overallPercent: Number,
  overallLevel: String,           // Beginner | Intermediate | Advanced
  recommendedCourseNumbers: [Number],
  recommendedPackage: String,     // bronze … diamond
  createdAt: Date,
}, opts('skillAssessments'));

const skillAssessmentScoreSchema = new mongoose.Schema({
  assessmentId: { type: ObjectId, index: true },
  userId: ObjectId,
  email: String,
  area: String,
  areaTitle: String,
  position: Number,               // order the areas were chosen in (1–3)
  correct: Number,
  total: Number,
  knowledgePercent: Number,       // questions answered right
  selfRating: Number,             // 1–5
  percent: Number,                // 80% knowledge + 20% self-rating
  level: String,
  createdAt: Date,
}, opts('skillAssessmentScores'));

const skillAssessmentAnswerSchema = new mongoose.Schema({
  assessmentId: { type: ObjectId, index: true },
  userId: ObjectId,
  area: String,
  questionCode: String,
  chosen: Number,                 // the option picked (as shown), null = "I don't know yet"
  correct: Boolean,
  createdAt: Date,
}, opts('skillAssessmentAnswers'));

export const SkillAssessment = model('SkillAssessment', skillAssessmentSchema);
export const SkillAssessmentScore = model('SkillAssessmentScore', skillAssessmentScoreSchema);
export const SkillAssessmentAnswer = model('SkillAssessmentAnswer', skillAssessmentAnswerSchema);
