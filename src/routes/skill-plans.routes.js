// Skill assessment → skill report → yearly packages (learning portal → Dashboard). Signed-in learners only, except the
// package list. Package payment by CCAvenue: POST /api/payments/ccavenue/order with { packageCode } (payment.routes).
import { requireUser, requireStaff } from '../middleware/auth.middleware.js';
import { skillPlansController } from '../controllers/skill-plans.controller.js';

export function skillPlansRoutes(r, { services, json }) {
  const S = skillPlansController(services);
  r.get('/api/skills/questions', requireUser, S.questions);   // the questions (no answers)
  r.post('/api/skills/start', json, requireUser, S.start);   // adaptive: details, role, interests, ratings → first question
  r.post('/api/skills/answer', json, requireUser, S.answer); // adaptive: one answer → the next question (harder or easier)
  r.post('/api/skills', json, requireUser, S.submit);         // answers (or a finished attemptId) → scores and report (skillAssessments)
  r.get('/api/skills/latest', requireUser, S.latest);         // the last report, for the dashboard
  r.get('/api/packages', S.packages);                         // Bronze … Diamond (subscriptionPackages)
  r.get('/api/packages/mine', requireUser, S.mine);           // the learner's packages (learnerSubscriptions)
  r.post('/api/packages/unlock', json, requireUser, S.unlock); // open a course with the active package
  r.get('/api/admin/skills-packages', requireStaff, S.staffList); // Admin: assessments and packages bought
  r.get('/api/admin/packages', requireStaff, S.adminPackages);                    // Admin → Packages: all, also hidden ones
  r.patch('/api/admin/packages/:packageCode', requireStaff, json, S.savePackage); // price, credit, courses, text, isActive (shown or hidden)
}
