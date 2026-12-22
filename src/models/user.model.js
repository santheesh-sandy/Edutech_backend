// User → collection "users": sign-in accounts only (never sent to the browser with the password hash).
// Everything else about a person (address, city, state, college …) is in learnerProfiles.
import mongoose from 'mongoose';
import { opts, model, Mixed } from './model-base.js';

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
  lastSignInAt: Date,
  createdAt: Date,
}, opts('users'));
userSchema.index({ createdAt: -1 });

export const User = model('User', userSchema);
