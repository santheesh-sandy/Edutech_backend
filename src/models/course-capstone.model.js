// CourseCapstone → collection "courseCapstoneProjects": capstone projects of a course, in order (one document each).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';

const courseCapstoneSchema = new mongoose.Schema({
  courseId: { type: ObjectId, index: true },  // → courses._id
  courseNumber: Number,
  capstoneNumber: Number,
  capstoneCode: String,
  icon: String,
  title: String,
  brief: String,
  moduleNumbers: [Number],
  outcomes: [String],
  tools: [String],
  steps: [String],
}, opts('courseCapstoneProjects'));

export const CourseCapstone = model('CourseCapstone', courseCapstoneSchema);
