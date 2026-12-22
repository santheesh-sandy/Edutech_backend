// The pre-assessment (after sign-in, before the dashboard). Every document is flat: no objects inside, so each field
// is one column in Atlas / exports. A learner takes it once.
//   skillAssessments        one per learner: personal details, about the learner, overall result, recommendations
//   skillAssessmentScores   one per skill area the learner chose: score and level
//   skillAssessmentAnswers  one per question answered
//   skillAssessmentAttempts the adaptive round in progress: which questions were served and how each was answered
//                           (the server picks the next one from it); marked done when the report is saved
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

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
  mirpInterest: String,           // Interested | Not interested (Manufacturing Industry Readiness Program); empty on older assessments
  // MIRP interested: its 4 questions are asked instead of the rest (method 'mirp': no scores, Silver with the MIRP course)
  mirpExperience: String, mirpRole: String, mirpPractical: String, mirpStart: String,
  areas: [String],                // skill areas assessed (networking, cyber …), at most 3
  // career role, interests and work style (adaptive assessment; empty on the first, one-shot assessments)
  method: String,                 // 'adaptive' | 'mirp' | missing (one-shot)
  careerRole: String,             // network-engineer … explore
  careerRoleTitle: String,
  interests: [String],            // skill areas the learner is interested in (1–3)
  learningStyle: String,
  teamStyle: String,
  motivation: String,
  roleReadiness: Number,          // % ready for the career role (each area's score against its target)
  gapAreas: [String],             // areas below their target, biggest gap first
  strengthAreas: [String],        // areas at or above their target
  focusTopics: [String],          // topics answered wrong, to learn next
  packageReasons: [String],       // why the package was suggested
  // the result
  overallPercent: Number,
  overallLevel: String,           // Beginner | Intermediate | Advanced
  recommendedCourseNumbers: [Number],
  recommendedPackage: String,     // bronze … diamond
  attemptId: Mixed,               // → skillAssessmentAttempts._id (adaptive)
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
  targetPercent: Number,          // the score the career role needs in this area (adaptive)
  gapPercent: Number,             // target − score (0 when reached)
  difficultyReached: String,      // easy | medium | hard: where the adaptive questions ended
  missedTopics: [String],
  createdAt: Date,
}, opts('skillAssessmentScores'));

const skillAssessmentAnswerSchema = new mongoose.Schema({
  assessmentId: { type: ObjectId, index: true },
  userId: ObjectId,
  area: String,
  questionCode: String,
  chosen: Number,                 // the option picked (as shown), null = "I don't know yet"
  correct: Boolean,
  difficulty: String,             // easy | medium | hard (adaptive)
  topic: String,
  position: Number,               // order it was asked in (adaptive)
  createdAt: Date,
}, opts('skillAssessmentAnswers'));

// flat as well: parallel arrays, one entry per question served (served[i] was answered chosen[i], right[i])
const skillAssessmentAttemptSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },
  email: String,
  status: String,                 // open | done
  // personal details and about the learner, checked at the start and copied into skillAssessments at the end
  fullName: String, phone: String, gender: String, city: String, state: String, qualification: String, institution: String, passingYear: Number,
  stage: String, goal: String, hours: String, mirpInterest: String,
  careerRole: String, interests: [String], learningStyle: String, teamStyle: String, motivation: String,
  areas: [String],                // the areas assessed, in order
  selfRatings: [Number],          // one per area (1–5)
  perArea: Number,                // questions each area gets
  served: [String],               // question codes, in the order asked
  chosen: [Number],               // option picked (as shown) for each answered question
  right: [Boolean],
  current: String,                // the question waiting for an answer (null when all are answered)
  createdAt: Date,
  updatedAt: Date,
}, opts('skillAssessmentAttempts'));


export const SkillAssessment = model('SkillAssessment', skillAssessmentSchema);
export const SkillAssessmentScore = model('SkillAssessmentScore', skillAssessmentScoreSchema);
export const SkillAssessmentAnswer = model('SkillAssessmentAnswer', skillAssessmentAnswerSchema);
export const SkillAssessmentAttempt = model('SkillAssessmentAttempt', skillAssessmentAttemptSchema);
