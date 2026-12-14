// SearchEntry → collection "websiteSearchEntries": what the website search box can find.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const searchEntrySchema = new mongoose.Schema({
  entryCode: { type: String, required: true },
  title: { type: String, required: true },
  category: { type: String, required: true },    // heading in the results list
  categoryKey: String,                           // picks the icon: COURSES | CAREERS | PROJECTS | INTERNSHIPS | HACKATHONS | WEBINARS | COE
  badge: String,
  path: { type: String, required: true },        // page opened by the result
  description: String,
  keywords: { type: [String], default: [] },     // used for matching, never sent to the browser
  sortOrder: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  createdAt: Date,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('websiteSearchEntries'));
searchEntrySchema.index({ entryCode: 1 }, { unique: true });

export const SearchEntry = model('SearchEntry', searchEntrySchema);
