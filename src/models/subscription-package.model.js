// SubscriptionPackage → collection "subscriptionPackages": the yearly packages (Bronze, Silver, Gold, Platinum).
// The list below is the source of truth: when PACKAGE_PRICING_VERSION goes up, the server writes it into MongoDB once
// (new prices, package credit, which packages are on sale), except into a package edited in Admin → Packages, which keeps
// what Admin saved. Diamond is kept for old subscriptions but no longer sold.
// The learner pays the full price; skillCredit is earned by BUYING the package and comes off the next other package
// (services/package-credit.js).
import mongoose from 'mongoose';
import { opts, model } from './model-base.js';

const subscriptionPackageSchema = new mongoose.Schema({
  packageCode: { type: String, unique: true },   // bronze | silver | gold | platinum | diamond
  name: String,
  price: Number,                  // ₹ a year, GST included
  skillCredit: Number,            // ₹ credit earned by buying this package; taken off the next other package bought
  pricingVersion: Number,         // which PACKAGE_PRICING_VERSION wrote price and credit
  courseLimit: Number,            // courses the learner may open; null = all courses
  durationDays: Number,           // 365
  sortOrder: Number,
  color: String,
  isActive: Boolean,              // false: hidden (not shown, not sold); learners who bought it keep it
  stage: String,                  // stage, note, includes: only when edited in Admin; otherwise PACKAGE_FEATURES below
  note: String,
  includes: { type: [String], default: undefined }, // 'Projects: 1 Mini Project' per feature; nothing after the colon = not included
  updatedBy: mongoose.Schema.Types.ObjectId,        // the staff member who edited it
  createdAt: Date,
  updatedAt: Date,
}, opts('subscriptionPackages'));

export const SubscriptionPackage = model('SubscriptionPackage', subscriptionPackageSchema);

// raise this whenever STANDARD_PACKAGES changes, so live databases pick up the new prices
export const PACKAGE_PRICING_VERSION = 4; // 4: the credit is earned by buying, used on the next package (no effectiveValue)

const PRICES = [
  { packageCode: 'bronze', name: 'Bronze', price: 2499, skillCredit: 500, courseLimit: 1, durationDays: 365, sortOrder: 1, color: '#b8742c', isActive: true },
  { packageCode: 'silver', name: 'Silver', price: 4999, skillCredit: 1000, courseLimit: 3, durationDays: 365, sortOrder: 2, color: '#7d8590', isActive: true },
  { packageCode: 'gold', name: 'Gold', price: 6999, skillCredit: 1500, courseLimit: 5, durationDays: 365, sortOrder: 3, color: '#c99a06', isActive: true },
  { packageCode: 'platinum', name: 'Platinum', price: 8999, skillCredit: 2000, courseLimit: 10, durationDays: 365, sortOrder: 4, color: '#7c4dbd', isActive: true },
  { packageCode: 'diamond', name: 'Diamond', price: 5999, skillCredit: 0, courseLimit: null, durationDays: 365, sortOrder: 5, color: '#2f8fd8', isActive: false },
];
export const STANDARD_PACKAGES = PRICES;

// what each package includes (the package comparison on the website): a stage name and one line per feature (null = not
// included). Shown on the package cards and with the package the skill report suggests, until Admin → Packages saves other text
// (stage, note, includes).
const F = (courses, useCases, projects, hackathons, labs, assessment, certification, internship, placement, employer) =>
  [['Courses', courses], ['Use cases', useCases], ['Projects', projects], ['Hackathons', hackathons], ['Practical labs', labs], ['Assessment', assessment],
    ['Certification', certification], ['Internship screening', internship], ['Placement preparation', placement], ['Employer connect', employer]];
export const PACKAGE_FEATURES = {
  bronze: { stage: 'Learn', features: F('1 Foundation Course', 'Introduction', 'Basic Assignment', 'Participation Access', 'Basic Demonstrations', 'Self-assessment', 'Course Completion', null, null, null) },
  silver: { stage: 'Practise', features: F('1 Core + 1 Supporting Module', '2 Practical Use Cases', '1 Mini Project', 'Internal Challenges', 'Guided Practical Exercises', 'Module-level Checks', 'Course Completion', null, 'Basic Career Orientation', null) },
  gold: { stage: 'Validate & Intern', note: 'Formal competency validation, certification and internship readiness begin at Gold.',
    features: F('Advanced / Specialised Course', 'Industry Problem Statements', '1 Capstone / Live Project', 'Industry Challenges', 'Structured Practical Exposure', 'Formal Competency Assessment', 'Assessment-based Certification', 'Included', 'Internship Interview Readiness', 'Internship Connect') },
  platinum: { stage: 'Specialise & Get Employed', note: 'Assured placement for eligible candidates, subject to defined conditions.',
    features: F('Additional Specialisation', 'Advanced Industry Applications', '2 Advanced Projects', 'Advanced Challenges', 'Extended / Specialised Labs', 'Advanced Assessment', 'Advanced Certification', 'Advanced Screening', 'Full Placement Preparation', 'Placement Drives / Employer Connect') },
};
