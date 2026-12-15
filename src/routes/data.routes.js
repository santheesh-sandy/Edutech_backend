// /rest/v1/* → data.controller → data.service / account.service: what the learning portal reads and saves.
// Only the addresses below exist. Field names: models/tables.js, who may do what: policies/table-access.policy.js
import { requireUser, requireStaff } from '../middleware/auth.middleware.js';
import { dataController } from '../controllers/data.controller.js';

export function dataRoutes(r, { services, json }) {
  const D = dataController(services);
  r.get('/rest/v1/staff-dashboard', requireStaff, D.staffDashboard);
  r.get('/rest/v1/learner-dashboard', requireUser, D.learnerDashboard);

  // the profile and the progress of the signed-in learner (staff can read everyone's)
  r.get('/rest/v1/learner-profiles', D.read('profiles'));
  r.put('/rest/v1/learner-profiles', json, D.save('profiles'));
  r.get('/rest/v1/learning-progress', D.read('learner_state'));
  r.put('/rest/v1/learning-progress', json, D.save('learner_state'));

  // questions to the mentor: learners ask, staff answer and delete
  r.get('/rest/v1/mentor-questions', D.read('doubts'));
  r.post('/rest/v1/mentor-questions', json, D.add('doubts'));
  r.patch('/rest/v1/mentor-questions/:id', json, D.change('doubts'));
  r.delete('/rest/v1/mentor-questions', json, D.remove('doubts'));

  // Scan QR & pay: learners send the UTR, staff approve or reject
  r.get('/rest/v1/payment-requests', D.read('payment_requests'));
  r.post('/rest/v1/payment-requests', json, D.add('payment_requests'));
  r.patch('/rest/v1/payment-requests/:id', json, D.change('payment_requests'));

  // registrations, colleges, students, users, batches: the public forms add, staff do the rest
  r.get('/rest/v1/career-records', D.read('hub_records'));
  r.post('/rest/v1/career-records', json, D.add('hub_records'));
  r.put('/rest/v1/career-records', json, D.save('hub_records'));
  r.delete('/rest/v1/career-records', json, D.remove('hub_records'));

  r.get('/rest/v1/course-catalog', D.courseCatalog);
  r.put('/rest/v1/course-catalog', json, D.save('site_courses'));                // Admin → Courses (staff only)
  r.delete('/rest/v1/course-catalog', json, D.remove('site_courses'));           // Delete forever: course + its content (services/course-purge.js)

  r.get('/rest/v1/login-accounts', D.loginAccounts);                             // Admin → Users (staff only)
  r.post('/rest/v1/confirm-password-setup', D.confirmPasswordSetup);             // a student set the invite password
}
