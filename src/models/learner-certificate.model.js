// LearnerCertificate → collection "learnerCertificates": one document per course certificate a learner earned.
// Kept apart from learnerProgress; split and joined in models/learner-progress-parts.js. enrollmentId, courseId,
// startedAt and completedAt are added by the server (models/learner-enrollments.js).
import mongoose from 'mongoose';
import { opts, model, Mixed, ObjectId } from './model-base.js';

const learnerCertificateSchema = new mongoose.Schema({
  userId: { type: ObjectId, index: true },  // → users._id
  courseNumber: Mixed,      // → courses.courseNumber
  issuedOn: Mixed,          // date of the certificate (as the portal keeps it)
  enrollmentId: ObjectId,   // → learnerEnrollments._id
  courseId: ObjectId,       // → courses._id
  courseTitle: String,
  startedAt: Date,          // the course was started (enrolment)
  completedAt: Date,        // the course was completed (certificate date)
  createdAt: Date,
  updatedAt: Date,
}, opts('learnerCertificates'));

export const LearnerCertificate = model('LearnerCertificate', learnerCertificateSchema);
