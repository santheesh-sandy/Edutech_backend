// /api/courses, /api/media → course.controller → course.service + s3.service (courses and videos)
import { courseController } from '../controllers/course.controller.js';

export function courseRoutes(r, { services }) {
  const C = courseController(services);
  r.get('/api/courses', C.list);
  r.get('/api/course-image/:id', C.image);
  r.get('/api/media/:token/*', C.media);
}
