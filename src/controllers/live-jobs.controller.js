// /api/live-jobs (public, read only) and /api/admin/live-jobs (staff)
import { asyncHandler as h } from '../utils/api-error.js';

export function liveJobsController({ liveJobs, companyOpenings }) {
  const fresh = (res) => res.set('Cache-Control', 'no-store');
  return {
    // load first, so an error answer is never marked as cacheable
    list: h(async (req, res) => { const body = await liveJobs.list(req.query.courses); res.set('Cache-Control', 'public, max-age=300').json(body); }),
    adminList: h(async (_req, res) => fresh(res).json(await liveJobs.adminList())),
    refresh: h(async (_req, res) => fresh(res).json({ data: await liveJobs.refreshNow() })),
    add: h(async (req, res) => { const data = await companyOpenings.add(req.ctx, req.body); fresh(res).status(201).json({ data }); }),
    save: h(async (req, res) => fresh(res).json({ data: await companyOpenings.save(req.ctx, req.params.id, req.body) })),
    remove: h(async (req, res) => fresh(res).json({ data: await companyOpenings.remove(req.params.id) })),
    setHidden: h(async (req, res) => fresh(res).json({ data: await liveJobs.setHidden(req.ctx, req.params.id, (req.body || {}).isHidden) })),
  };
}
