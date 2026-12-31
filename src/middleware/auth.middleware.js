// Authentication & authorization middleware.
//   attachUser   every request: req.ctx = { uid, email, role, staffRole(), isStaff() } from the "Authorization: Bearer <token>" header
//   requireUser  401 unless signed in
//   requireStaff 403 unless the account is staff (admin or mentor)
//   requireAdmin 403 unless it is an admin
//   requireAmbassadorStaff   admin, mentor or coordinator (Admin → Ambassadors; a coordinator gets their own code only)
//   requireIndustryStaff     admin, mentor or industry (Admin → Jobs & internships)
import { ApiError } from '../utils/api-error.js';

export const attachUser = (auth) => (req, res, next) => { req.ctx = auth.context(req); next(); };

export const requireUser = (req, res, next) => {
  if (!req.ctx || !req.ctx.uid) return next(new ApiError(401, 'Invalid or expired session', 'no_session'));
  next();
};

const requireRole = (...roles) => (req, res, next) => {
  if (!req.ctx || !req.ctx.uid) return next(new ApiError(401, 'Please log in', 'no_session'));
  req.ctx.staffRole().then((role) => next(roles.includes(role) ? undefined : new ApiError(403, 'Staff only', '42501')), next);
};
export const requireStaff = requireRole('admin', 'mentor');
export const requireAdmin = requireRole('admin');
export const requireAmbassadorStaff = requireRole('admin', 'mentor', 'coordinator');
export const requireIndustryStaff = requireRole('admin', 'mentor', 'industry');
