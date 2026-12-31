// Internships and jobs of the courses → live-jobs.controller → live-jobs.service (collected automatically → liveJobs)
// and company-opening.service (added by staff → companyOpenings). Staff routes: admin, mentor and the Industry Connect login.
import { requireIndustryStaff } from '../middleware/auth.middleware.js';
import { liveJobsController } from '../controllers/live-jobs.controller.js';

export function liveJobsRoutes(r, { services, json }) {
  const L = liveJobsController(services), path = '/api/admin/live-jobs';
  r.get('/api/live-jobs', L.list);                              // Internships page; ?courses=1,6 Dashboard → Internships & Jobs
  r.get(path, requireIndustryStaff, L.adminList);               // Admin → Jobs & internships: both kinds, also hidden ones, last update
  r.post(path, requireIndustryStaff, json, L.add);              // add a company's opening to one or more courses
  r.post(path + '/refresh', requireIndustryStaff, L.refresh);   // collect the automatic ones now
  r.put(path + '/:id', requireIndustryStaff, json, L.save);     // change an added one
  r.patch(path + '/:id', requireIndustryStaff, json, L.setHidden); // { isHidden }: either kind
  r.delete(path + '/:id', requireIndustryStaff, L.remove);      // delete an added one
}
