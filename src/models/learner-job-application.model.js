// LearnerJobApplication → collection "learnerJobApplications": one document per job or internship a learner applied
// for, with the status Admin set. Kept apart from learnerProgress; split and joined in models/learner-progress-parts.js.
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const learnerJobApplicationSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },  // → users._id
  jobIndex: Mixed,          // the job's place in the portal's Jobs & internships list (0 = first)
  applicationNumber: Number, // order the learner applied in
  status: String,           // Applied, Shortlisted … (set by Admin; none = Applied)
  isApplied: Boolean,       // false: only a status is kept (the learner withdrew)
}, opts('learnerJobApplications'));

export const LearnerJobApplication = model('LearnerJobApplication', learnerJobApplicationSchema);
