// SubscriptionPackage → collection "subscriptionPackages": the yearly packages (Bronze, Silver, Gold, Platinum).
// The list below is the source of truth: when PACKAGE_PRICING_VERSION goes up, the server writes it into MongoDB once
// (new prices, skill credit, which packages are on sale). Diamond is kept for old subscriptions but no longer sold.
import mongoose from 'mongoose';
import { opts, model } from './model-base.js';

const subscriptionPackageSchema = new mongoose.Schema({
  packageCode: { type: String, unique: true },   // bronze | silver | gold | platinum | diamond
  name: String,
  price: Number,                  // ₹ a year, GST included
  skillCredit: Number,            // ₹ credit redeemable toward the next stage upgrade
  effectiveValue: Number,         // ₹ price − skill credit
  pricingVersion: Number,         // which PACKAGE_PRICING_VERSION wrote price and credit
  courseLimit: Number,            // courses the learner may open; null = all courses
  durationDays: Number,           // 365
  sortOrder: Number,
  color: String,
  isActive: Boolean,
  createdAt: Date,
  updatedAt: Date,
}, opts('subscriptionPackages'));

export const SubscriptionPackage = model('SubscriptionPackage', subscriptionPackageSchema);

// raise this whenever STANDARD_PACKAGES changes, so live databases pick up the new prices
export const PACKAGE_PRICING_VERSION = 3;

// effective value = price paid − skill credit (worked out below and stored with each package)
const PRICES = [
  { packageCode: 'bronze', name: 'Bronze', price: 2499, skillCredit: 500, courseLimit: 1, durationDays: 365, sortOrder: 1, color: '#b8742c', isActive: true },
  { packageCode: 'silver', name: 'Silver', price: 4999, skillCredit: 1000, courseLimit: 3, durationDays: 365, sortOrder: 2, color: '#7d8590', isActive: true },
  { packageCode: 'gold', name: 'Gold', price: 6999, skillCredit: 1500, courseLimit: 5, durationDays: 365, sortOrder: 3, color: '#c99a06', isActive: true },
  { packageCode: 'platinum', name: 'Platinum', price: 8999, skillCredit: 2000, courseLimit: 10, durationDays: 365, sortOrder: 4, color: '#7c4dbd', isActive: true },
  { packageCode: 'diamond', name: 'Diamond', price: 5999, skillCredit: 0, courseLimit: null, durationDays: 365, sortOrder: 5, color: '#2f8fd8', isActive: false },
];
export const STANDARD_PACKAGES = PRICES.map((p) => ({ ...p, effectiveValue: p.price - p.skillCredit }));
