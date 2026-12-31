// LiveJob → collection "liveJobs": internships and fresher jobs of other companies that match an InGage
// course. Collected automatically every Friday (services/live-jobs.service.js); Admin can only hide or show one.
// One flat document per opening. Roles at InGage itself are in jobOpenings.
import mongoose from 'mongoose';
import { opts, model } from './model-base.js';

export const LIVE_JOB_TYPES = ['Internship', 'Fresher job'];

const liveJobSchema = new mongoose.Schema({
  jobKey: { type: String, required: true }, // the same opening keeps its key at every update
  jobType: { type: String, enum: LIVE_JOB_TYPES, required: true },
  title: { type: String, required: true },
  companyName: { type: String, required: true },
  location: String,
  cities: { type: [String], default: undefined },
  payText: String,
  monthlyPay: Number,        // lowest pay a month in rupees; none = not stated
  experience: String,
  applyLink: { type: String, required: true },
  sourceName: String,        // where the opening was found
  courseNumbers: { type: [Number], default: undefined }, // → courses.courseNumber this opening matches
  lastDateText: String,
  closesAt: Date,            // end of the last date (India time); none = no date given
  checkedAt: Date,           // when the source last saw it
  isOpen: { type: Boolean, default: true },   // still on the list at the last update
  isHidden: { type: Boolean, default: false }, // hidden by Admin; an update never changes it
  createdAt: Date,
  updatedAt: Date,
}, opts('liveJobs'));
liveJobSchema.index({ jobKey: 1 }, { unique: true });
liveJobSchema.index({ isOpen: 1, isHidden: 1, closesAt: 1 });
liveJobSchema.index({ courseNumbers: 1 });

export const LiveJob = model('LiveJob', liveJobSchema);
