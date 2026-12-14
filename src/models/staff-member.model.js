// StaffMember → collection "staffMembers": admins and mentors.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const staffMemberSchema = new mongoose.Schema({
  userId: { type: ObjectId, unique: true },
  role: { type: String, enum: ['admin', 'mentor'] },
  createdAt: Date,
}, opts('staffMembers'));

export const StaffMember = model('StaffMember', staffMemberSchema);
