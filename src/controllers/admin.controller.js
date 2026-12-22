// /api/admin/*: staff-only reports for the portal's Admin dashboard (admin-report.service)
import { asyncHandler as h } from '../utils/api-error.js';

export function adminController({ adminReports, courseMedia, courseSync }) {
  return {
    paymentErrors: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await adminReports.paymentErrors(req.query || {}))),
    learnerDetail: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await adminReports.learnerDetail((req.query || {}).email))),
    learnerStatus: h(async (req, res) => res.json(await adminReports.setLearnerStatus(req.body || {}))),
    // course videos and documents → Amazon S3 (course-media.service)
    mediaStart: h(async (req, res) => res.status(201).json(await courseMedia.start(req.ctx, req.body || {}))),
    mediaFile: h(async (req, res) => res.json(await courseMedia.receive(req.params.id, req))),
    mediaFinish: h(async (req, res) => res.json(await courseMedia.finish(req.params.id))),
    mediaList: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await courseMedia.list(req.query || {}))),
    // lessons from the course's S3 folder (course-sync.service)
    syncPlan: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await courseSync.plan(req.params.courseNumber))),
    syncApply: h(async (req, res) => {
      const b = req.body || {}, n = req.params.courseNumber;
      if (typeof b.auto === 'boolean') await courseSync.setAuto(n, b.auto);
      res.json(b.apply ? await courseSync.apply(n, req.ctx.email || 'Admin') : await courseSync.plan(n));
    }),
  };
}
