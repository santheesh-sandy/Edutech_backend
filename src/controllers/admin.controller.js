// /api/admin/*: staff-only reports for the portal's Admin dashboard (admin-report.service)
import { asyncHandler as h } from '../utils/api-error.js';

export function adminController({ adminReports, courseMedia }) {
  return {
    paymentErrors: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await adminReports.paymentErrors(req.query || {}))),
    newForms: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await adminReports.newForms(req.query || {}))),
    learnerDetail: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await adminReports.learnerDetail((req.query || {}).email))),
    learnerStatus: h(async (req, res) => res.json(await adminReports.setLearnerStatus(req.body || {}))),
    // course videos and documents → Amazon S3 (course-media.service)
    mediaStart: h(async (req, res) => res.status(201).json(await courseMedia.start(req.ctx, req.body || {}))),
    mediaFile: h(async (req, res) => res.json(await courseMedia.receive(req.params.id, req))),
    mediaFinish: h(async (req, res) => res.json(await courseMedia.finish(req.params.id))),
    mediaList: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await courseMedia.list(req.query || {}))),
  };
}
