// /api/website/* (public, read only) and /api/admin/website/courses (staff)
import { asyncHandler as h } from '../utils/api-error.js';

// the same for every visitor: browsers keep it for a minute, then ask again (304 when nothing changed)
const shared = (res) => res.set('Cache-Control', 'public, max-age=60');

export function websiteController({ website, websiteAdmin }) {
  // load first, so an error answer is never marked as cacheable
  const answer = (load) => h(async (req, res) => { const body = await load(req); shared(res).json(body); });
  return {
    courses: answer((req) => website.courses(req.query)),
    course: answer(async (req) => ({ data: await website.course(req.params.slug) })),
    jobs: answer((req) => website.jobs(req.query)),
    hackathons: answer(async () => ({ data: await website.hackathons() })),
    search: answer(async (req) => ({ data: await website.search(req.query.q) })),
    coupon: h(async (req, res) => res.json({ data: await website.coupon(req.params.code, req.ip, req.query.course, req.query.for === 'package' ? String(req.query.package || '').toLowerCase().slice(0, 20) || true : false) })),

    adminList: h(async (req, res) => res.json(await websiteAdmin.list(req.query))),
    adminCreate: h(async (req, res) => res.status(201).json({ data: await websiteAdmin.create(req.body, req.ctx.uid) })),
    adminUpdate: h(async (req, res) => res.json({ data: await websiteAdmin.update(req.params.id, req.body, req.ctx.uid) })),
    adminRemove: h(async (req, res) => { await websiteAdmin.remove(req.params.id); res.status(204).end(); }),
  };
}
