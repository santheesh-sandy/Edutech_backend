// /auth/v1/*: accounts and sign-in. Sign-in tokens go only into HttpOnly cookies (utils/cookies.js): the JSON answers
// carry no tokens, just when the login ends and who is signed in.
import { asyncHandler as h } from '../utils/api-error.js';
import { REFRESH, REFERRAL, AMBASSADOR, AMBASSADOR_PATH, readCookie, setCookie, sendSession, clearSession } from '../utils/cookies.js';

export function authController({ auth, config }) {
  const refreshToken = (req) => readCookie(req, REFRESH) || (req.body && req.body.refreshToken) || '';
  return {
    loginOptions: (req, res) => res.json(auth.loginOptions()),
    signup: h(async (req, res) => res.json(await auth.signup(req.body || {}, req.ip, { referralCode: readCookie(req, REFERRAL) }))),
    login: h(async (req, res) => res.json(sendSession(req, res, await auth.passwordLogin(req.body || {}, req.ip), config))),
    googleLogin: h(async (req, res) => res.json(sendSession(req, res, await auth.google(req.body || {}, { referralCode: readCookie(req, REFERRAL) }), config))),
    refreshSession: h(async (req, res) => {
      let s;
      try { s = await auth.refresh({ refreshToken: refreshToken(req) }); } catch (e) { clearSession(req, res); throw e; }
      res.json(sendSession(req, res, s, config));
    }),
    otp: h(async (req, res) => res.json(await auth.otp(req.body || {}, req.ctx))),
    recover: h(async (req, res) => res.json(await auth.recover(req.body || {}))),
    verify: h(async (req, res) => {
      const r = await auth.verifyLink(req.query);
      if (typeof r === 'string') return res.redirect(r);
      sendSession(req, res, r.session, config);
      res.redirect(r.url);
    }),
    getUser: h(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json(await auth.getUser(req.ctx.uid)); }),
    updateUser: h(async (req, res) => res.json(await auth.updateUser(req.ctx.uid, req.body || {}, refreshToken(req)))),
    logout: h(async (req, res) => {
      await auth.logout(req.ctx, { refreshToken: refreshToken(req) }, req.query.scope);
      clearSession(req, res);
      setCookie(req, res, AMBASSADOR, '', 0, AMBASSADOR_PATH); // opened with this learner login: it ends too
      res.status(204).end();
    }),
  };
}
