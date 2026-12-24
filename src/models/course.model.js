// Course → collection "courses": one flat document per course (no wrapper object).
// courseNumber 999999 holds job listings ({ listType: 'jobs', jobs, jobIndexesByCourse }), 999998 hackathons
// ({ listType: 'hackathons', hackathons }).
// courseType says what a course is:
//   portal             learners buy and study it in the learning portal; with a "slug" it also has a public page
//   google / jobRole   a public program page only (courseNumber from 900001): never listed, sold or opened in the portal
// Modules, lessons, quiz questions and capstones are in their own collections (models/course-parts.js);
// only short lists of words or numbers (skills, jobRoles, jobIndexes …) stay arrays here.
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

// fields that describe the record, not the course content (everything else is content)
export const COURSE_RECORD_FIELDS = ['_id', 'courseNumber', 'isDeleted', 'isBuiltIn', 'updatedAt', 'updatedBy', 'moduleCount', 'capstoneCount',
  'courseType', 'sortOrder', 'slugAliases', 'slugKeywords', 'pageModules', 'pageProjects', 'createdAt', 's3AutoSync', 'lastS3Sync'];
// public page fields Admin edits with the course: sent to staff only, and kept when a save does not mention them
export const COURSE_PAGE_FIELDS = ['slug', 'pageImage', 'pageDescription', 'level'];
export const PAGE_ONLY_TYPES = ['google', 'jobRole'];
export const PORTAL_COURSE = { courseType: { $nin: PAGE_ONLY_TYPES } }; // filter: courses of the learning portal
// filter: none of these flags is on. The seed stores flags as 1/0, and Mongoose would turn the 1 in { $nin: [1, true] }
// into true (so every course stored with 1 slips through); inside $expr Mongoose leaves the values as written.
export const flagsOff = (...flags) => ({ $expr: { $and: flags.map((f) => ({ $not: { $in: [{ $ifNull: ['$' + f, false] }, [1, true]] } })) } });
export const FIRST_PAGE_ONLY_NUMBER = 900001;

const courseSchema = new mongoose.Schema({
  courseNumber: { type: Number, unique: true },
  title: String,
  category: String,
  icon: String,
  coverImage: String,
  summary: String,
  durationHours: Number,
  fee: Number,
  deliveryMode: String,
  unit: String,                 // what a module is called on the course page; empty = "Module"
  packageCodes: { type: [String], default: undefined },  // the packages that can open it (MIRP: silver, gold, platinum); empty = all
  noCapstones: Boolean,         // a course without capstone projects (MIRP: practical days instead)
  comingSoon: Boolean,
  learningStartsOn: String,     // yyyy-mm-dd: on sale now, lessons open that day (services/course-start.js); empty = open
  isHidden: Boolean,
  skills: { type: [Mixed], default: undefined },
  learningOutcomes: { type: [Mixed], default: undefined },
  projectOutcomes: { type: [Mixed], default: undefined },
  jobRoles: { type: [Mixed], default: undefined },
  industries: { type: [Mixed], default: undefined },
  prerequisites: { type: [Mixed], default: undefined },
  salaryRanges: { type: [Mixed], default: undefined },        // [{ jobRole, minLakhs, maxLakhs }]
  jobIndexes: { type: [Mixed], default: undefined },
  mediaBaseUrl: String,
  moduleCount: Number,          // modules in courseModules (null = no curriculum)
  capstoneCount: Number,        // projects in courseCapstoneProjects (null = none)
  // --- public page (/courses/…) ---
  courseType: { type: String, enum: ['portal', ...PAGE_ONLY_TYPES] },
  slug: String,                 // page address; empty = no public page
  slugAliases: { type: [String], default: undefined },  // other addresses that open the page
  slugKeywords: { type: [String], default: undefined },
  sortOrder: Number,
  level: String,
  pageImage: String,            // empty = the cover image
  pageDescription: String,      // empty = the summary
  pageModules: { type: [Mixed], default: undefined },   // shown until the course has a curriculum
  pageProjects: { type: [Mixed], default: undefined },  // shown until the course has capstone projects
  // --- google / jobRole pages only ---
  programTitle: String,
  programCode: String,           // the team's own code, e.g. GEN-AI-101 (never sent to the website)
  trackLabel: String,
  domainLabel: String,
  duration: String,             // "8–12 Weeks"
  courseDays: String,
  isHighDemand: Boolean,
  originalPrice: { type: Number, min: 0 },
  hero: Mixed,
  program: Mixed,               // { name, badgeCode, color, modules }
  enrollment: Mixed,            // price card wording
  projects: { type: [Mixed], default: undefined },
  responsibilitiesSection: Mixed,
  careerFlow: Mixed,
  careerOpportunities: Mixed,
  hiringCompanies: Mixed,
  // --- Admin → Courses → Edit ---
  introVideoUrl: String,        // Overview: the intro video
  introduction: String,         // Overview: text at the top of the course page
  businessUse: String,          // Overview: how it is used in business
  toolsCovered: { type: [Mixed], default: undefined },
  industryRelevance: Mixed,     // Industry: why the skill matters to employers
  applicationAreas: { type: [Mixed], default: undefined },
  placementSupport: Mixed,      // Placement: { stats, points, note }
  courseMaterials: { type: [Mixed], default: undefined },     // files for the whole course
  moduleExplanationVideos: Mixed,   // course 1 with the built-in lessons: { moduleIndex: video link }
  s3AutoSync: Boolean,          // false: new files in the course's S3 folder are not added by themselves
  isAddedByAdmin: Mixed,        // made in Admin (not one of the built-in courses)
  isRemoved: Mixed, wasHiddenBeforeRemoval: Mixed,   // Admin → Courses → Remove (Restore puts it back as it was)
  deletedForever: Boolean,      // its content was erased; the number is not used again
  // --- the two rows that are lists, not courses (999998 hackathons, 999999 jobs) ---
  listType: String,             // hackathons | jobs
  hackathons: { type: [Mixed], default: undefined },
  jobs: { type: [Mixed], default: undefined },
  jobIndexesByCourse: Mixed,    // { courseNumber: [index in jobs] }
  createdAt: Date,
  isDeleted: { type: Boolean, default: false },
  isBuiltIn: Boolean,
  updatedAt: Date,
  updatedBy: ObjectId,
}, opts('courses'));
courseSchema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $gt: '' } } });

export const Course = model('Course', courseSchema);
