// LearnerProfile → collection "learnerProfiles": a learner's details (one per user).
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const learnerProfileSchema = new mongoose.Schema({
  userId: { type: ObjectId, unique: true },
  email: String,
  fullName: String,
  phone: String,
  college: String,
  address: String,               // house / street / area: fills in the billing address at checkout
  city: String,
  state: String,
  pinCode: String,               // 6 digits
  profilePhoto: String,          // small JPEG as a data URL
  currentSituation: String,      // school | college | graduate | working | career_break | other
  careerGoal: String,
  hoursPerWeek: Number,
  education: String,
  resumeFilePath: String,         // file in GridFS "resumeFiles": <userId>/resume.<pdf|docx|txt>
  resumeFileName: String,
  resumeDetails: Mixed,           // details read from the resume
  updatedAt: Date,
}, opts('learnerProfiles'));

export const LearnerProfile = model('LearnerProfile', learnerProfileSchema);
