// LoginSession → collection "loginSessions": signed-in sessions (hashed refresh tokens, used once, expire).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const loginSessionSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },
  tokenHash: { type: String, unique: true },
  createdAt: Date,
  expiresAt: { type: Date, expires: 0 },
}, opts('loginSessions'));

export const LoginSession = model('LoginSession', loginSessionSchema);
