// CourseBatch → collection "courseBatches": scheduled runs of a course (Admin → Batches).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

export const BATCH_STATUSES = ['open', 'running', 'completed', 'closed'];

const courseBatchSchema = new mongoose.Schema({
  batchCode: { type: String, required: true, unique: true }, // typed by staff, or BAT-00001 given by the server
  batchName: String,
  courseTitle: String,
  trainerName: String,
  startsOn: String,                                          // yyyy-mm-dd
  timeZone: String,
  capacity: Number,
  status: { type: String, enum: BATCH_STATUSES, default: 'open' },
  notes: String,
  updatedBy: ObjectId,
  createdAt: Date,
  updatedAt: Date,
}, opts('courseBatches'));
courseBatchSchema.index({ createdAt: -1 });

export const CourseBatch = model('CourseBatch', courseBatchSchema);
