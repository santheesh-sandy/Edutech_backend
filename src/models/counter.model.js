// Counter → collection "numberCounters": server only; number sequences (questionNumber).
import mongoose from 'mongoose';
import { opts, model } from './model-base.js';

const counterSchema = new mongoose.Schema({
  name: { type: String, unique: true },
  value: Number,
}, opts('numberCounters'));

export const Counter = model('Counter', counterSchema);
