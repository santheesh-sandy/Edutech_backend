// JobOpening → collection "jobOpenings": roles on the Careers page (listingType "career") and the Apply page ("apply").
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const list = { type: [String], default: undefined };
const jobOpeningSchema = new mongoose.Schema({
  jobCode: { type: String, required: true },
  listingType: { type: String, enum: ['career', 'apply'], required: true },
  title: { type: String, required: true },
  department: String,
  location: String,
  // career
  type: { type: String },
  level: String,
  experience: String,
  about: String,
  responsibilities: list,
  requirements: list,
  // apply
  category: String,
  experienceLevel: String,
  applicationType: String,
  targetJourney: list,
  description: String,
  highlights: list,
  skills: list,
  sortOrder: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  createdAt: Date,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('jobOpenings'));
jobOpeningSchema.index({ listingType: 1, jobCode: 1 }, { unique: true });
jobOpeningSchema.index({ listingType: 1, isActive: 1, sortOrder: 1 });

export const JobOpening = model('JobOpening', jobOpeningSchema);
