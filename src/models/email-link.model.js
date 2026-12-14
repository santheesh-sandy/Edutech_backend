// EmailLink → collection "accountEmailLinks": one-time links in account emails.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const emailLinkSchema = new mongoose.Schema({
  userId: ObjectId,
  purpose: String,                // confirmEmail | signInLink | resetPassword
  tokenHash: { type: String, unique: true },
  redirectTo: String,
  expiresAt: { type: Date, expires: 0 },
}, opts('accountEmailLinks'));

export const EmailLink = model('EmailLink', emailLinkSchema);
