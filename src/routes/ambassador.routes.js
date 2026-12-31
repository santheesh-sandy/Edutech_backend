// Student and Faculty Ambassadors → ambassador.controller → ambassador.service → ambassadors, users.referredBy, learnerEnrollments
import express from 'express';
import { requireAmbassadorStaff, requireStaff, requireUser } from '../middleware/auth.middleware.js';
import { ambassadorController } from '../controllers/ambassador.controller.js';

export function ambassadorRoutes(r, { services }) {
  const A = ambassadorController(services), json = express.json({ limit: '20kb' });
  r.post('/api/ambassador/join', json, A.join);                       // { ambassadorType, fullName, email, phone, college, department, password | joinToken }
  r.post('/api/ambassador/login', json, A.login);                     // { ambassadorType, email, password }
  r.post('/api/ambassador/google-login', json, A.google);             // { ambassadorType, accessToken } → logged in, or { join } for the form
  r.post('/api/ambassador/learner-login', requireUser, json, A.learner); // the student dashboard: {} or, to connect an account once, { email, password } → the same answers
  r.post('/api/ambassador/logout', A.logout);
  r.post('/api/ambassador/forgot-password', json, A.forgot);          // { email, pageUrl }
  r.post('/api/ambassador/reset-password', json, A.resetPassword);    // { token, password }
  r.get('/api/ambassador/me', A.me);
  r.get('/api/ambassador/members', A.members);                        // who joined with the link, and their progress
  r.get('/api/ambassador/referral/:code', A.referral);                // checkout: whose code it is
  // Admin → Ambassadors (a coordinator: everything but approving and pausing)
  r.get('/api/admin/ambassadors', requireAmbassadorStaff, A.list);
  r.patch('/api/admin/ambassadors/:id', requireStaff, json, A.setStatus); // { status: active | paused, pageUrl }
  r.get('/api/admin/ambassadors/:id/members', requireAmbassadorStaff, A.staffMembers);
  r.get('/api/admin/ambassadors/:id/message', requireAmbassadorStaff, A.message);        // ?pageUrl= the welcome message, to read first
  r.post('/api/admin/ambassadors/:id/message', requireAmbassadorStaff, json, A.sendMessage); // { pageUrl }: email it
}
