// RateLimit → collection "requestLimits": server only; request counters that expire on their own.
import mongoose from 'mongoose';
import { opts, model } from './model-base.js';

const rateLimitSchema = new mongoose.Schema({
  key: { type: String, unique: true },
  count: Number,
  expiresAt: { type: Date, expires: 0 },
}, opts('requestLimits'));

export const RateLimit = model('RateLimit', rateLimitSchema);
