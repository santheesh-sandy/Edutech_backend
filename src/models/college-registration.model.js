// CollegeRegistration → collection "collegeRegistrations": one document per college that filled the College
// Registration form (/college-registration, step 1 of College Registration → Fee Payment → Career Readiness).
// Saved by services/college-registration.service.js after every field is checked. Admin → College registrations lists
// it (through the Career Hub record careerHubRecordId, which staff update: status, webinar date, notes).
import mongoose from 'mongoose';
import { opts, model } from './model-base.js';

// the choices of the form; the website shows the same lists (portal/public/hub-forms.js)
export const INSTITUTION_TYPES = ['Engineering College', 'Arts & Science College', 'Polytechnic College', 'University', 'Management / Business School', 'Medical / Paramedical College', 'School', 'Other'];
export const STUDENT_COUNTS = ['Below 100', '100 – 250', '251 – 500', '501 – 1000', 'Above 1000'];
export const TRAINING_INTERESTS = ['Internship Programme 2026–27', 'Career Readiness Programme', 'AI & Data Science', 'Full Stack Development', 'Cloud & DevOps',
  'Cyber Security', 'Embedded Systems & IoT', 'Industry 4.0 & Robotics', 'PCB & VLSI Design', 'Other'];

const collegeRegistrationSchema = new mongoose.Schema({
  registrationNumber: { type: String, required: true, unique: true }, // CR-2026-00001, shown to the college
  collegeName: { type: String, required: true },
  collegeEmail: { type: String, required: true },                    // lower case
  contactPersonName: { type: String, required: true },
  mobileNumber: { type: String, required: true },                    // +91XXXXXXXXXX
  institutionType: { type: String, required: true, enum: INSTITUTION_TYPES },
  studentCount: { type: String, required: true, enum: STUDENT_COUNTS },
  trainingInterest: { type: String, required: true, enum: TRAINING_INTERESTS },
  termsAccepted: { type: Boolean, required: true },
  termsAcceptedAt: Date,
  status: { type: String, default: 'new' },                          // new; staff progress is kept on the Career Hub record
  careerHubRecordId: String,                                         // → registrationsAndStudents.recordId
  pageUrl: String,
  createdAt: Date,
  updatedAt: Date,
}, opts('collegeRegistrations'));
collegeRegistrationSchema.index({ collegeEmail: 1, createdAt: -1 });
collegeRegistrationSchema.index({ createdAt: -1 });

export const CollegeRegistration = model('CollegeRegistration', collegeRegistrationSchema);
