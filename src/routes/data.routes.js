// /rest/v1/* → data.controller → data.service / account.service: what the learning portal reads and saves.
// Only the addresses below exist. Field names: models/tables.js, who may do what: policies/table-access.policy.js
import { requireUser, requireStaff, requireAdmin } from '../middleware/auth.middleware.js';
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

  // lists staff keep in Admin (a student reads their own record; colleges register with POST /api/college-registrations)
  for (const [path, table] of [['student-records', 'student_records'], ['college-registrations', 'college_registrations'], ['course-batches', 'course_batches']]) {
    r.get('/rest/v1/' + path, D.read(table));
    r.post('/rest/v1/' + path, json, D.add(table));
    r.put('/rest/v1/' + path, json, D.save(table));
    r.delete('/rest/v1/' + path, json, D.remove(table));
  }

  r.get('/rest/v1/course-catalog', D.courseCatalog);
  r.put('/rest/v1/course-catalog', json, D.save('site_courses'));                // Admin → Courses (staff only)
  r.delete('/rest/v1/course-catalog', json, D.remove('site_courses'));           // Delete forever: course + its content (services/course-purge.js)

  r.get('/rest/v1/login-accounts', D.loginAccounts);                             // Admin → Users (staff only)
  r.delete('/rest/v1/login-accounts', json, D.eraseAccounts);                    // Admin → Learners / Users → Delete: { emails: [ … ] }
  r.post('/api/admin/staff', requireAdmin, json, D.saveStaff);                   // Admin → Users: { email, fullName, role, password? } adds a staff login or changes its role
  r.delete('/api/admin/staff/:id', requireAdmin, D.removeStaff);                 // no Admin access any more; the account stays
  r.post('/rest/v1/confirm-password-setup', D.confirmPasswordSetup);             // a student set the invite password
}
