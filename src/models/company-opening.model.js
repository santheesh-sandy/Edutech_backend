// CompanyOpening → collection "companyOpenings": openings of client companies, added by staff to one or more courses
// (Admin → Jobs & internships) and shown to the learners of those courses. Openings collected automatically are in liveJobs, roles at InGage in jobOpenings.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

export const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Internship', 'Contract', 'Freelance'];

const companyOpeningSchema = new mongoose.Schema({
  clientCompany: { type: String, required: true },
  industrySector: String,
  employmentType: { type: String, enum: EMPLOYMENT_TYPES, required: true },
  roleDomain: { type: String, required: true },
  vacancies: { type: Number, required: true },
  eligibility: String,
  experience: String,
  location: String,
  salaryStipend: String,
  perksBenefits: String,
  courseNumbers: { type: [Number], default: undefined }, // → courses
  isHidden: { type: Boolean, default: false },
  createdBy: ObjectId, // → users
  updatedBy: ObjectId,
  createdAt: Date,
  updatedAt: Date,
}, opts('companyOpenings'));
companyOpeningSchema.index({ createdAt: -1 });

export const CompanyOpening = model('CompanyOpening', companyOpeningSchema);
