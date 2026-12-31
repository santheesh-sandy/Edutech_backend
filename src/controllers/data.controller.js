// /rest/v1/*: the learning portal's data (routes/data.routes.js)
//   GET reads, POST adds, PUT saves (adds, or changes the one that exists), PATCH changes one, DELETE removes.
// A request body is only the data itself; every answer is { data }.
import { createHash } from 'node:crypto';
import { asyncHandler as h } from '../utils/api-error.js';

export function dataController({ data, accounts }) {
  const answer = (work) => h(async (req, res) => res.json({ data: await work(req) }));
  return {
    read: (table) => answer((req) => data.read(table, req.ctx, req.query)),
    add: (table) => answer((req) => data.add(table, req.ctx, req.body)),
    save: (table) => answer((req) => data.save(table, req.ctx, req.body)),
    change: (table) => answer((req) => data.change(table, req.ctx, req.params.id, req.body)),
    remove: (table) => answer((req) => data.remove(table, req.ctx, req.body)),
    staffDashboard: h(async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.json({ data: await data.staffDashboard(req.ctx) });
    }),
    learnerDashboard: h(async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.json({ data: await data.learnerDashboard(req.ctx) });
    }),
    courseCatalog: h(async (req, res) => {
      // ?courseNumber=2,7: only these courses, read fresh from the database (Admin asks this before saving them)
      if (req.query.courseNumber !== undefined) return res.json(await data.read('site_courses', req.ctx, { courseNumber: req.query.courseNumber }));
      // the answer depends on who asks (video links for enrolled learners): never cached
      // a caller sending the tag of its last answer gets "304 not changed" when nothing changed (checked here:
      // browsers send no-cache with these requests, so the automatic Express check would not apply)
      let body = JSON.stringify(await data.courseCatalog(req.ctx));
      // the list is kept for a minute: its links may hold the local PUBLIC_API_URL (public-url.middleware)
      if (req.linkBase) body = body.split(req.linkBase.from + '/api/').join(req.linkBase.to + '/api/');
      const etag = 'W/"' + createHash('sha1').update(body).digest('base64url') + '"';
      res.set({ 'Cache-Control': 'private, no-store', Vary: 'Origin, Authorization', ETag: etag });
      if (req.get('if-none-match') === etag) return res.status(304).end();
      res.type('application/json').send(body);
    }),
    loginAccounts: answer((req) => accounts.loginAccounts(req.ctx)),
    saveStaff: answer((req) => accounts.saveStaff(req.ctx, req.body || {})),
    removeStaff: answer((req) => accounts.removeStaff(req.ctx, req.params.id)),
    eraseAccounts: answer((req) => accounts.eraseAccounts(req.ctx, req.body)),
    confirmPasswordSetup: answer((req) => accounts.confirmPasswordSetup(req.ctx)),
  };
}
