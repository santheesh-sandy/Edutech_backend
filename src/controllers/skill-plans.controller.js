// /api/skills/* and /api/packages/*: skill assessment, skill report, yearly packages (skill-plans.service)
import { asyncHandler as h } from '../utils/api-error.js';

export function skillPlansController({ skillPlans }) {
  const fresh = (res) => res.set('Cache-Control', 'no-store');
  return {
    questions: h(async (req, res) => fresh(res).json(await skillPlans.questions(req.ctx))),
    start: h(async (req, res) => fresh(res).status(201).json(await skillPlans.start(req.ctx, req.body || {}))),
    answer: h(async (req, res) => fresh(res).json(await skillPlans.answer(req.ctx, req.body || {}))),
    submit: h(async (req, res) => res.status(201).json(await skillPlans.submit(req.ctx, req.body || {}))),
    latest: h(async (req, res) => fresh(res).json(await skillPlans.latest(req.ctx))),
    packages: h(async (req, res) => res.set('Cache-Control', 'no-cache').json({ packages: await skillPlans.packages() })),
    mine: h(async (req, res) => fresh(res).json(await skillPlans.mine(req.ctx))),
    unlock: h(async (req, res) => res.status(201).json(await skillPlans.unlock(req.ctx, req.body || {}))),
    adminPackages: h(async (_req, res) => fresh(res).json(await skillPlans.adminPackages())),
    savePackage: h(async (req, res) => fresh(res).json(await skillPlans.savePackage(req.ctx, req.params.packageCode, req.body || {}))),
    staffList: h(async (req, res) => fresh(res).json(await skillPlans.staffList(req.query || {}))),
  };
}
