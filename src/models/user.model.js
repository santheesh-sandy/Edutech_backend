// User → collection "users": sign-in accounts only (never sent to the browser with the password hash).
// Everything else about a person (address, city, state, college …) is in learnerProfiles.
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  passwordHash: String,
  fullName: String,
  phone: String,
  signInMethod: { type: String, default: 'email' },    // email | google
  linkedAccounts: { type: [Mixed], default: [] },      // ways to sign in: 'email', 'google'
  googleAccountId: String,
  googleLinkedAt: Date,
  emailConfirmedAt: Date,
  emailVerifiedAt: Date,                               // the person proved the address is theirs: an email link of ours, or Google
  lastSignInAt: Date,
  referredBy: ObjectId,                                // → ambassadors._id: signed up with an ambassador's link, or bought with the code
  referredAt: Date,
  createdAt: Date,
}, opts('users'));
userSchema.index({ createdAt: -1 });
userSchema.index({ referredBy: 1, createdAt: -1 }, { partialFilterExpression: { referredBy: { $type: 'objectId' } } });

export const User = model('User', userSchema);
