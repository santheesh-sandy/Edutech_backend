// LearnerResume → collection "learnerResumes": the resume a learner fills in the resume builder (one per learner).
// Kept apart from learnerProgress; split and joined in models/learner-progress-parts.js.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const learnerResumeSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },  // → users._id
  fullName: String, targetRole: String, email: String, phone: String, location: String, profileLink: String,
  summary: String, skills: String, projects: String, experience: String, education: String, certifications: String, languages: String,
}, opts('learnerResumes'));

export const LearnerResume = model('LearnerResume', learnerResumeSchema);
