// /api/admin/* → admin.controller → admin-report.service: what staff see in Admin → Payment errors and a learner's details
import express from 'express';
import { requireStaff } from '../middleware/auth.middleware.js';
import { adminController } from '../controllers/admin.controller.js';

export function adminRoutes(r, { services }) {
  const A = adminController(services);
  r.get('/api/admin/payment-errors', requireStaff, A.paymentErrors);   // ?days=90&limit=200&source=server|browser
  r.get('/api/admin/learner-detail', requireStaff, A.learnerDetail);   // ?email=
  // Admin → Courses → Edit → "Upload video": the file goes to Amazon S3 under <course>/Module NN/videos|documents/
  const json = express.json({ limit: '20kb' });
  r.patch('/api/admin/learner-status', requireStaff, json, A.learnerStatus); // { email, jobIndex, status } or { email, taskStatus: 'Reviewed' }
  r.get('/api/admin/media', requireStaff, A.mediaList);                 // ?courseNumber=
  r.post('/api/admin/media', requireStaff, json, A.mediaStart);         // { courseNumber, moduleNumber, lessonNumber, part, fileName, size } → { id, uploadUrl }
  r.put('/api/admin/media/:id/file', requireStaff, A.mediaFile);        // the file itself, when the browser cannot PUT to S3 directly
  r.post('/api/admin/media/:id/finish', requireStaff, A.mediaFinish);   // checks the file is in S3
  // Admin → Courses → Edit → "Sync from S3": files in the course's S3 folder that no lesson uses yet → lessons
  r.get('/api/admin/s3-sync/:courseNumber', requireStaff, A.syncPlan);    // what would be added
  r.post('/api/admin/s3-sync/:courseNumber', requireStaff, json, A.syncApply); // { apply: true, auto: true|false }
}
