// WebsiteForm → collection "websiteFormSubmissions": Contact, Apply, Careers, Internships, course / CoE enquiries, program registrations.
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const websiteFormSchema = new mongoose.Schema({
  formType: String,
  subject: String,
  pageUrl: String,
  name: String,
  email: String,
  phone: String,
  answers: { type: Mixed, default: {} },           // { "Question label": "answer" }
  attachmentFileId: String,       // file in GridFS "formAttachmentFiles"
  attachmentName: String,
  attachmentSize: Number,
  attachmentType: String,
  status: { type: String, enum: ['new', 'contacted', 'closed', 'spam'], default: 'new' },
  staffNote: String,
  paymentOrderNumber: String,     // program registration paid online (CCAvenue)
  paymentAmount: Number,
  paymentStatus: String,
  paymentTrackingId: String,
  paymentMode: String,
  userId: ObjectId,
  createdAt: Date,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('websiteFormSubmissions'));
websiteFormSchema.index({ formType: 1, createdAt: -1 });
websiteFormSchema.index({ status: 1, createdAt: -1 });
websiteFormSchema.index({ email: 1 });

export const WebsiteForm = model('WebsiteForm', websiteFormSchema);
