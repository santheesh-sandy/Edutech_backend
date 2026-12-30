// Internships and jobs collected automatically and matched to the courses → live-jobs.service → liveJobs
import { requireStaff } from '../middleware/auth.middleware.js';
import { liveJobsController } from '../controllers/live-jobs.controller.js';

export function liveJobsRoutes(r, { services, json }) {
  const L = liveJobsController(services);
  r.get('/api/live-jobs', L.list);                                        // Internships page; ?courses=1,6 Dashboard → Internships & Jobs
  r.get('/api/admin/live-jobs', requireStaff, L.adminList);               // Admin → Jobs & internships: also hidden ones, last update
  r.post('/api/admin/live-jobs/refresh', requireStaff, L.refresh);        // update now
  r.patch('/api/admin/live-jobs/:id', requireStaff, json, L.setHidden);   // { isHidden }
}
