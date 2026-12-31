// StaffMember → collection "staffMembers": admins, mentors and coordinators (a coordinator opens Admin → Ambassadors only).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

export const STAFF_ROLES = ['admin', 'mentor', 'coordinator'];

const staffMemberSchema = new mongoose.Schema({
  userId: { type: ObjectId, unique: true },
  role: { type: String, enum: STAFF_ROLES },
  createdAt: Date,
  loginsAfter: Date, // set when the account's email was not proven: a login opened before this time gets no staff access
}, opts('staffMembers'));

export const StaffMember = model('StaffMember', staffMemberSchema);
