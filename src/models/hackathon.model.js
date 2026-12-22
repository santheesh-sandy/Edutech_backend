// Hackathon → collection "hackathons": the Hackathons page (active challenges and previous results).
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const hackathonSchema = new mongoose.Schema({
  hackathonCode: { type: String, required: true },
  eventStatus: { type: String, enum: ['active', 'previous'], required: true },
  title: { type: String, required: true },
  subtitle: String,
  badge: String,
  domain: String,
  image: String,
  description: String,
  targetTools: { type: [String], default: undefined },
  // active
  registrationDeadline: Mixed, finaleDate: Mixed, prizePool: Mixed, teamSize: Mixed, eligibility: Mixed, format: Mixed, statusColor: String,
  // previous
  year: Mixed, prize: Mixed,
  phases: { type: [Mixed], default: undefined },
  winner: Mixed,
  runnersUp: { type: [Mixed], default: undefined },
  sortOrder: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  createdAt: Date,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('hackathons'));
hackathonSchema.index({ hackathonCode: 1 }, { unique: true });
hackathonSchema.index({ eventStatus: 1, isActive: 1, sortOrder: 1 });

export const Hackathon = model('Hackathon', hackathonSchema);
