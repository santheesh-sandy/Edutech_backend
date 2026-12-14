// /api/website/* → website.controller → website.service → courses, jobOpenings, hackathons,
// websiteSearchEntries, discountCoupons (see API.md, "Website content"). Page texts are JSON files in the frontend (src/mocks).
import { websiteController } from '../controllers/website.controller.js';
import { requireStaff } from '../middleware/auth.middleware.js';

export function websiteRoutes(r, { services, json }) {
  const C = websiteController(services);
  r.get('/api/website/courses', C.courses);
  r.get('/api/website/courses/:slug', C.course);
  r.get('/api/website/jobs', C.jobs);
  r.get('/api/website/hackathons', C.hackathons);
  r.get('/api/website/search', C.search);
  r.get('/api/website/coupons/:code', C.coupon);

  // Admin → Courses: the Google and job role program pages
  r.get('/api/admin/website/courses', requireStaff, C.adminList);
  r.post('/api/admin/website/courses', requireStaff, json, C.adminCreate);
  r.put('/api/admin/website/courses/:id', requireStaff, json, C.adminUpdate);
  r.delete('/api/admin/website/courses/:id', requireStaff, C.adminRemove);
}
