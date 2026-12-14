// /auth/v1/* → auth.controller → auth.service (accounts, sign-in, sessions, email links)
import express from 'express';
import { requireUser } from '../middleware/auth.middleware.js';
import { authController } from '../controllers/auth.controller.js';

export function authRoutes(r, { services, config, json }) {
  const A = authController({ ...services, config });
  const auth = express.Router();
  auth.get('/login-options', A.loginOptions);       // the Google client ID, asked for when someone clicks Google
  auth.post('/signup', json, A.signup);
  auth.post('/login', json, A.login);               // email + password
  auth.post('/google-login', json, A.googleLogin);
  auth.post('/refresh-session', json, A.refreshSession);
  auth.post('/otp', json, A.otp);                   // email sign-in link / Admin invite
  auth.post('/recover', json, A.recover);           // password-reset email
  auth.get('/verify', A.verify);                    // the link in those emails
  auth.get('/user', requireUser, A.getUser);
  auth.put('/user', json, requireUser, A.updateUser);
  auth.post('/logout', json, A.logout);
  r.use('/auth/v1', auth);
}
