// SubscriptionPackage → collection "subscriptionPackages": the yearly packages (Bronze … Diamond).
// Filled with the standard five the first time the server needs them; price and course count can be changed here.
import mongoose from 'mongoose';
import { opts, model } from './model-base.js';

const subscriptionPackageSchema = new mongoose.Schema({
  packageCode: { type: String, unique: true },   // bronze | silver | gold | platinum | diamond
  name: String,
  price: Number,                  // ₹ a year, GST included
  courseLimit: Number,            // courses the learner may open; null = all courses
  durationDays: Number,           // 365
  sortOrder: Number,
  color: String,
  isActive: Boolean,
  createdAt: Date,
  updatedAt: Date,
}, opts('subscriptionPackages'));

export const SubscriptionPackage = model('SubscriptionPackage', subscriptionPackageSchema);

export const STANDARD_PACKAGES = [
  { packageCode: 'bronze', name: 'Bronze', price: 499, courseLimit: 1, durationDays: 365, sortOrder: 1, color: '#b8742c', isActive: true },
  { packageCode: 'silver', name: 'Silver', price: 1299, courseLimit: 3, durationDays: 365, sortOrder: 2, color: '#7d8590', isActive: true },
  { packageCode: 'gold', name: 'Gold', price: 1999, courseLimit: 5, durationDays: 365, sortOrder: 3, color: '#c99a06', isActive: true },
  { packageCode: 'platinum', name: 'Platinum', price: 3499, courseLimit: 10, durationDays: 365, sortOrder: 4, color: '#7c4dbd', isActive: true },
  { packageCode: 'diamond', name: 'Diamond', price: 5999, courseLimit: null, durationDays: 365, sortOrder: 5, color: '#2f8fd8', isActive: true },
];
