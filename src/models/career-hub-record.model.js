// CareerHubRecord → collection "registrationsAndStudents": Career Hub records (registrations, college registrations,
// students, users, batches, career-readiness answers). recordId is the id the website gives the record.
import mongoose from 'mongoose';
import { opts, model, Mixed } from './model-base.js';

const careerHubRecordSchema = new mongoose.Schema({
  recordId: { type: String, unique: true },
  recordType: String,            // registration | college | student | user | batch | readiness
  status: String,
  email: String,
  details: { type: Mixed, default: {} },
  isDeleted: { type: Boolean, default: false },
  createdAt: Date,
  updatedAt: Date,
}, opts('registrationsAndStudents'));
careerHubRecordSchema.index({ recordType: 1, createdAt: -1 });
careerHubRecordSchema.index({ recordType: 1, email: 1 });

export const CareerHubRecord = model('CareerHubRecord', careerHubRecordSchema);
