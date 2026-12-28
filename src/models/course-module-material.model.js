// CourseModuleMaterial → collection "courseModuleMaterials": extra files (notes, lab files, sheets, pictures) of one
// lesson, or of a whole module, in order (one document each). Files for the whole course are in courses.courseMaterials.
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const courseModuleMaterialSchema = new mongoose.Schema({
  courseId: { type: ObjectId, index: true },  // → courses._id
  courseNumber: Number,
  moduleId: { type: ObjectId, index: true },  // → courseModules._id
  lessonNumber: Number,         // the lesson of that module it belongs to; not there = for the whole module
  materialNumber: Number,       // 1, 2, 3 … within its lesson (or module)
  materialCode: String,         // the portal's id of this file
  title: String,
  fileUrl: String,              // S3 address (learners get short-lived links)
}, opts('courseModuleMaterials'));

export const CourseModuleMaterial = model('CourseModuleMaterial', courseModuleMaterialSchema);
