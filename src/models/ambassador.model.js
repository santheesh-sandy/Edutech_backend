// Ambassador → collection "ambassadors": Student and Faculty Ambassadors, one record per email. They log in with a password,
// with Google, or with the learner account they already have (learnerUserId). A learner who signs up with an ambassador's link keeps users.referredBy → ambassadors._id.
//   pending   asked to join, waiting for InGage   active   approved: has a link and sees the members   paused   stopped by InGage
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

// who can ask to join. A third type, coordinator, is the one code of an Ambassador Coordinator (staff): made by the server.
export const AMBASSADOR_TYPES = ['student', 'faculty'];
export const AMBASSADOR_STATUSES = ['pending', 'active', 'paused'];

const ambassadorSchema = new mongoose.Schema({
  ambassadorType: { type: String, enum: [...AMBASSADOR_TYPES, 'coordinator'], required: true },
  status: { type: String, enum: AMBASSADOR_STATUSES, default: 'pending' },
  referralCode: { type: String, unique: true, required: true },   // SA-XXXXXX (student) | FA-XXXXXX (faculty) | CA-XXXXXX (coordinator)
  email: { type: String, unique: true, required: true },          // lower case
  passwordHash: String,           // none: signs in with Google or the learner account
  googleAccountId: String,        // set by "Continue with Google"
  learnerUserId: ObjectId,        // → users: the learner account that may open this one
  emailVerifiedAt: Date,          // the email is really theirs: Google or a confirmed learner account said so, or a password link was opened
  fullName: String,
  phone: String,
  college: String,
  department: String,
  resetTokenHash: String,         // password reset link: works once, 24 hours
  resetExpiresAt: Date,
  lastSignInAt: Date,
  welcomeSentAt: Date,            // the last welcome message (services/ambassador-message.js)
  approvedAt: Date,               // the first time it became active
  updatedBy: ObjectId,            // the staff account that changed the status last
  createdAt: Date,
  updatedAt: Date,
}, opts('ambassadors'));
ambassadorSchema.index({ createdAt: -1 });

export const Ambassador = model('Ambassador', ambassadorSchema);
