// Authentication & authorization middleware.
//   attachUser   every request: req.ctx = { uid, email, role, isStaff() } from the "Authorization: Bearer <token>" header
//   requireUser  401 unless signed in
//   requireStaff 403 unless the account is staff (admin or mentor)
import { ApiError } from '../utils/api-error.js';

export const attachUser = (auth) => (req, res, next) => { req.ctx = auth.context(req); next(); };

export const requireUser = (req, res, next) => {
  if (!req.ctx || !req.ctx.uid) return next(new ApiError(401, 'Invalid or expired session', 'no_session'));
  next();
};

export const requireStaff = (req, res, next) => {
  if (!req.ctx || !req.ctx.uid) return next(new ApiError(401, 'Please log in', 'no_session'));
  req.ctx.isStaff().then((yes) => next(yes ? undefined : new ApiError(403, 'Staff only', '42501')), next);
};
