// /api/ambassador/* (the ambassador's own pages) and /api/admin/ambassadors (staff): ambassador.service
import { asyncHandler as h } from '../utils/api-error.js';
import { AMBASSADOR, AMBASSADOR_PATH, readCookie, setCookie } from '../utils/cookies.js';
import { AMBASSADOR_LOGIN_SECONDS } from '../services/ambassador.service.js';

export function ambassadorController({ ambassadors: S }) {
  const signedIn = (req, res, { token, ambassador }) => {
    setCookie(req, res, AMBASSADOR, token, AMBASSADOR_LOGIN_SECONDS, AMBASSADOR_PATH);
    res.json({ data: ambassador });
  };
  // logged in, or { join }: what is known already, for the join form
  const enter = (req, res, r) => (r.join ? res.json({ data: r }) : signedIn(req, res, r));
  const me = (req) => S.current(readCookie(req, AMBASSADOR));
  return {
    join: h(async (req, res) => signedIn(req, res.status(201), await S.join(req.body, req.ip))),
    login: h(async (req, res) => signedIn(req, res, await S.login(req.body, req.ip))),
    google: h(async (req, res) => enter(req, res, await S.google(req.body, req.ip))),
    learner: h(async (req, res) => enter(req, res, await S.learner(req.ctx, req.body, req.ip))),
    logout: (req, res) => { setCookie(req, res, AMBASSADOR, '', 0, AMBASSADOR_PATH); res.json({ data: { ok: true } }); },
    me: h(async (req, res) => res.json({ data: S.view(await me(req)) })),
    members: h(async (req, res) => res.json({ data: await S.myMembers(await me(req)) })),
    referral: h(async (req, res) => res.json({ data: await S.referral(req.ctx, req.params.code, req.ip) })),
    forgot: h(async (req, res) => res.json({ data: await S.forgot(req.body) })),
    resetPassword: h(async (req, res) => res.json({ data: await S.resetPassword(req.body) })),
    // staff
    list: h(async (req, res) => res.json({ data: await S.list(req.ctx) })),
    setStatus: h(async (req, res) => res.json({ data: await S.setStatus(req.ctx, req.params.id, req.body) })),
    message: h(async (req, res) => res.json({ data: await S.message(req.params.id, req.query.pageUrl) })),
    sendMessage: h(async (req, res) => res.json({ data: await S.sendMessage(req.params.id, (req.body || {}).pageUrl) })),
    staffMembers: h(async (req, res) => res.json({ data: await S.membersForStaff(req.params.id) })),
  };
}
