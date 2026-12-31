// Accounts and sign-in: email + password, Google, email links (invites, magic links, password reset).
// Sessions: a short-lived access token (JWT, HS256) + a refresh token kept (hashed) in MongoDB, used once.
import bcrypt from 'bcryptjs';
import { ACCESS, readCookie } from '../utils/cookies.js';

// Passwords: bcrypt, a new random 16-byte salt for every hash (stored inside the hash), 2^12 rounds.
// Older hashes with 10 rounds still verify.
const BCRYPT_ROUNDS = 12;
export const hashPassword = (pw) => bcrypt.hash(String(pw), BCRYPT_ROUNDS);
export const passwordMatches = async (pw, hash) => !!hash && bcrypt.compare(String(pw || ''), hash);
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { User, LoginSession, EmailLink, StaffMember, LearnerProfile, RateLimit } from '../models/index.js';
import { toObjectId, newId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';
import { sha256, now, normEmail, okEmail, pwOk } from '../utils/helpers.js';
import { referrerOf, paidReferral } from './ambassador.service.js';
import { profileCheck } from '../policies/table-access.policy.js';

export const PASSWORD_RULE = 'Password must be 8–72 characters with at least one letter and one number.';

// email link purposes: the name stored in MongoDB ↔ the type the website's sign-in code expects
const PURPOSE = { signup: 'confirmEmail', magiclink: 'signInLink', recovery: 'resetPassword' };
const LINK_TYPE = Object.fromEntries(Object.entries(PURPOSE).map(([a, b]) => [b, a]));

// the name and phone kept with the sign-in account (the rest of a person's details: learnerProfiles)
export function metadataOf(u) {
  const m = {};
  if (u.fullName) m.fullName = u.fullName;
  if (u.phone) m.phone = u.phone;
  return m;
}
function metadataFields(meta) {
  const { fullName, phone } = meta || {};
  return { fullName: fullName ? String(fullName) : null, phone: phone ? String(phone) : null };
}
// answers given on the sign-up form: saved in the learner profile
function profileFields(meta) {
  const out = {};
  for (const f of ['currentSituation', 'careerGoal', 'hoursPerWeek', 'education']) if (meta[f] != null && meta[f] !== '') out[f] = meta[f];
  profileCheck(out);
  return out;
}

// ways this account signs in: 'email', 'google' (accounts saved before kept { provider, … })
const providerOf = (a) => (typeof a === 'string' ? a : a && a.provider);
// what the browser sees of an account (never the password hash)
export function publicUser(u) {
  if (!u) return null;
  const linked = u.linkedAccounts || [];
  const providers = [...new Set(linked.map(providerOf))];
  // only what the site uses: no provider account ids, sign-in times or confirmation dates
  return {
    id: String(u._id), email: u.email,
    details: metadataOf(u),
    signInMethod: u.signInMethod || 'email',
    linkedAccounts: providers,
  };
}

// user metadata from the browser: plain JSON, small
function cleanMeta(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
  const s = JSON.stringify(m);
  if (s.length > 20000) throw new ApiError(400, 'Profile data is too large.');
  return JSON.parse(s);
}

export function createAuthService({ config, mailer }) {
  const findUser = (q) => User.findOne(q).lean();

  function accessToken(u) {
    return jwt.sign({ sub: String(u._id), email: u.email, role: 'authenticated' }, config.jwtSecret, { algorithm: 'HS256', expiresIn: config.accessTtl });
  }
  // Only the staff collection determines access. Account details are user-editable.
  async function account(u) {
    const staff = await StaffMember.findOne({ userId: u._id }, { role: 1 }).lean();
    return { ...publicUser(u), isStaff: !!staff, role: staff ? staff.role : 'student' };
  }

  async function session(u) {
    const refresh = randomBytes(32).toString('base64url');
    await LoginSession.create({ userId: u._id, tokenHash: sha256(refresh), createdAt: now(), expiresAt: new Date(Date.now() + config.refreshTtlDays * 864e5) });
    await User.updateOne({ _id: u._id }, { $set: { lastSignInAt: now() } });
    return { accessToken: accessToken(u), refreshToken: refresh, expiresIn: config.accessTtl, expiresAt: Math.floor(Date.now() / 1000) + config.accessTtl, user: await account(u) };
  }

  // a request from another site never uses the login cookie (SameSite=Strict already stops browsers sending it)
  function sameSite(req) {
    const o = req.headers && req.headers.origin;
    if (!o) return true;
    const self = (req.protocol || 'http') + '://' + (req.headers.host || '');
    return o === self || config.allowedOrigins.includes(o);
  }

  // who is calling: { uid, email, role: 'anon' | 'authenticated', staffRole(), isStaff() }
  // isStaff(): admin or mentor. A coordinator or industry login is not: only routes with requireAmbassadorStaff / requireIndustryStaff let them in.
  function context(req) {
    const h = String((req.headers && req.headers.authorization) || '');
    const ctx = { uid: null, email: null, role: 'anon', _staff: undefined };
    const use = (t) => {
      if (!t || t.split('.').length !== 3) return false;
      try {
        const p = jwt.verify(t, config.jwtSecret, { algorithms: ['HS256'] });
        if (p.role === 'authenticated' && toObjectId(p.sub)) { ctx.uid = p.sub; ctx.email = normEmail(p.email); ctx.role = 'authenticated'; ctx._iat = p.iat; return true; }
      } catch { /* expired or not ours */ }
      return false;
    };
    if (!use(h.startsWith('Bearer ') ? h.slice(7) : '') && sameSite(req)) use(readCookie(req, ACCESS));
    ctx.staffRole = async () => {
      // Parallel reads in one request share the same permission lookup.
      if (ctx._staff === undefined) ctx._staff = ctx.uid
        ? StaffMember.findOne({ userId: toObjectId(ctx.uid) }, { role: 1, loginsAfter: 1 }).lean().then((s) => (!s || (s.loginsAfter && ctx._iat * 1000 + 999 < +s.loginsAfter) ? '' : s.role))
        : '';
      return ctx._staff;
    };
    ctx.isStaff = async () => ['admin', 'mentor'].includes(await ctx.staffRole());
    return ctx;
  }

  // fixed-window limiter kept in MongoDB (shared by every server instance); true = allowed
  async function limit(key, max, seconds) {
    const doc = await RateLimit.findOneAndUpdate({ key }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + seconds * 1000) } }, { upsert: true, returnDocument: 'after', lean: true });
    if (doc && doc.expiresAt < now()) { await RateLimit.deleteOne({ key }); return true; }
    return !doc || doc.count <= max;
  }

  // back to the site after an email link: only to an allowed site; another address keeps its page path on the first one
  function safeRedirect(to) {
    const home = config.allowedOrigins[0] || config.publicUrl;
    try {
      const u = new URL(String(to || ''));
      if (config.allowedOrigins.includes(u.origin)) return u.origin + u.pathname + u.search;
      return home + u.pathname;
    } catch { /* not a URL */ }
    return home;
  }

  async function newUser(email, { password, meta = {}, provider = 'email', confirmed = false, referralCode } = {}) {
    const answers = profileFields(meta), referredBy = (await referrerOf(referralCode)) || (await paidReferral(email));
    const u = {
      _id: newId(), email, passwordHash: password ? await hashPassword(password) : null, ...metadataFields(meta),
      signInMethod: provider, linkedAccounts: [provider],
      emailConfirmedAt: confirmed ? now() : null, ...(provider === 'google' ? { emailVerifiedAt: now() } : {}), lastSignInAt: null, createdAt: now(),
      ...(referredBy ? { referredBy, referredAt: now() } : {}), // joined with an ambassador's link, or paid with the code before signing up
    };
    await User.collection.insertOne(u);
    // every account has a learner profile
    await LearnerProfile.updateOne({ userId: u._id }, {
      $setOnInsert: { email, fullName: String(meta.fullName || '').slice(0, 120) || null, phone: String(meta.phone || '').slice(0, 20) || null, ...answers, updatedAt: now() },
    }, { upsert: true });
    return u;
  }

  async function emailLink(u, type, redirectTo, subjectLine, intro) {
    const token = randomBytes(32).toString('base64url'), tokenHash = sha256(token);
    await EmailLink.create({ userId: u._id, purpose: PURPOSE[type] || type, tokenHash, redirectTo: safeRedirect(redirectTo), expiresAt: new Date(Date.now() + 24 * 3600e3) });
    const link = `${config.publicUrl}/auth/v1/verify?token=${token}&type=${type}`;
    try {
      await mailer.send({ to: u.email, subject: subjectLine, text: `${intro}\n\n${link}\n\nThis link works once and expires in 24 hours. If you did not ask for it, ignore this email.`,
      html: `<p>${intro}</p><p><a href="${link}">${subjectLine}</a></p><p style="color:#666;font-size:13px">This link works once and expires in 24 hours. If you did not ask for it, ignore this email.</p>` });
    } catch (e) {
      // the mail server refused it: say so (not "on its way"), and let the person try again at once
      console.error(`Email not sent (${type}): ${e.code || ''} ${e.responseCode || ''} ${e.message}`);
      await EmailLink.deleteOne({ tokenHash });
      await RateLimit.deleteMany({ key: { $in: ['recover:' + u.email, 'otp:' + u.email] } });
      throw new ApiError(500, 'We could not send the email right now. Please try again later or contact us.', 'email_not_sent');
    }
  }

  function loginOptions() {
    return { googleClientId: config.googleClientId || null };
  }

  // opts.anyPassword: only the server-side setup script (npm run setup -- --admin) uses it; the website never can
  async function signup({ email, password, details, redirectTo }, ip, opts = {}) { // opts.referralCode: an ambassador's code
    email = normEmail(email);
    if (!okEmail(email)) throw new ApiError(400, 'Please enter a valid email address.');
    const pwAllowed = opts.anyPassword ? typeof password === 'string' && password.length >= 8 && password.length <= 72 : pwOk(password);
    if (!pwAllowed) throw new ApiError(400, opts.anyPassword ? 'Password must be 8–72 characters.' : PASSWORD_RULE);
    if (!(await limit('signup:' + (ip || ''), 20, 3600))) throw new ApiError(429, 'Too many sign-ups from this network. Try again later.');
    if (await User.exists({ email })) throw new ApiError(400, 'User already registered', 'user_already_exists');
    const u = await newUser(email, { password, meta: cleanMeta(details || {}), confirmed: !config.requireEmailConfirm, referralCode: opts.referralCode });
    if (config.requireEmailConfirm) {
      await emailLink(u, 'signup', redirectTo, `Confirm your ${config.siteName} account`, 'Welcome! Confirm your email to start learning:');
      return { user: publicUser(u), session: null };
    }
    return { user: publicUser(u), session: null, needsLogin: true };
  }

  async function passwordLogin({ email, password }, ip) {
    email = normEmail(email);
    if (!(await limit('login:' + email, 10, 300))) throw new ApiError(429, 'Too many attempts. Wait a few minutes and try again.');
    if (ip && !(await limit('loginip:' + ip, 60, 300))) throw new ApiError(429, 'Too many attempts from this network. Wait a few minutes and try again.');
    const u = await findUser({ email });
    if (u && !u.passwordHash) throw new ApiError(400, 'This account signs in with Google. Use “Continue with Google”, or “Forgot password?” to set a password.', 'no_password');
    if (!u || !(await passwordMatches(password, u.passwordHash))) throw new ApiError(400, 'Invalid login credentials', 'invalid_credentials');
    if (config.requireEmailConfirm && !u.emailConfirmedAt) throw new ApiError(400, 'Email not confirmed', 'email_not_confirmed');
    return session(u);
  }

  async function refresh({ refreshToken }) {
    const doc = await LoginSession.findOneAndDelete({ tokenHash: sha256(refreshToken || '') }).lean();
    if (!doc || doc.expiresAt < now()) throw new ApiError(401, 'Invalid Refresh Token', 'refresh_token_not_found');
    const u = await findUser({ _id: doc.userId });
    if (!u) throw new ApiError(401, 'User not found');
    return session(u);
  }

  // who signed in at Google: an ID token (One Tap) or an access token (popup) → the verified email (learners and ambassadors)
  async function googleIdentity(body) {
    if (!config.googleClientId) throw new ApiError(400, 'Google sign-in is not switched on.');
    let info;
    if (body.idToken) {
      info = await (await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(body.idToken))).json();
      if (info.aud !== config.googleClientId) throw new ApiError(401, 'This Google sign-in is for another site.');
    } else if (body.accessToken) {
      const ti = await (await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(body.accessToken))).json();
      if (ti.aud !== config.googleClientId && ti.azp !== config.googleClientId) throw new ApiError(401, 'This Google sign-in is for another site.');
      info = await (await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + body.accessToken } })).json();
      info.email_verified = info.email_verified ?? ti.email_verified;
    } else throw new ApiError(400, 'Missing Google token.');
    const email = normEmail(info.email);
    if (!okEmail(email) || !(info.email_verified === true || info.email_verified === 'true')) throw new ApiError(401, 'This Google account email is not verified.');
    return { email, fullName: String(info.name || ''), googleAccountId: info.sub };
  }

  // An account with the same email is linked. When nobody had proven that email yet, its password may be someone else's
  // (anyone can type any address at sign-up): Google proves the owner, so that password, its logins and email links end.
  async function google(body, { referralCode } = {}) {
    const { email, fullName, googleAccountId } = await googleIdentity(body);
    let u = await findUser({ email });
    if (u) {
      const proven = !!u.emailVerifiedAt || (u.linkedAccounts || []).some((a) => providerOf(a) === 'google');
      const set = { emailConfirmedAt: u.emailConfirmedAt || now(), emailVerifiedAt: u.emailVerifiedAt || now() };
      if (!proven && !(await StaffMember.exists({ userId: u._id }))) { // staff accounts are given by InGage
        set.passwordHash = null;
        await Promise.all([LoginSession.deleteMany({ userId: u._id }), EmailLink.deleteMany({ userId: u._id })]);
      }
      if (!(u.linkedAccounts || []).some((a) => providerOf(a) === 'google')) await User.updateOne({ _id: u._id }, { $set: { ...set, googleAccountId, googleLinkedAt: now() }, $push: { linkedAccounts: 'google' } });
      else await User.updateOne({ _id: u._id }, { $set: set });
    } else {
      u = await newUser(email, { meta: { fullName }, provider: 'google', confirmed: true, referralCode });
      await User.updateOne({ _id: u._id }, { $set: { googleAccountId, googleLinkedAt: now() } });
    }
    return session(await findUser({ _id: u._id }));
  }

  // email sign-in link: Admin's student invites (createUser) and "email me a link"
  async function otp({ email, createUser, details, redirectTo }, ctx = null) {
    email = normEmail(email);
    if (!okEmail(email)) throw new ApiError(400, 'Please enter a valid email address.');
    let u = await findUser({ email });
    if (!u) {
      if (!createUser) throw new ApiError(400, 'Signups not allowed for otp');
      // only staff create accounts by invite (Admin → students); otherwise anyone could make accounts for any email
      if (!ctx || !(await ctx.isStaff())) throw new ApiError(403, 'Only InGage staff can invite new students.', 'not_staff');
    }
    if (!(await limit('otp:' + email, 1, 60))) throw new ApiError(429, 'For security purposes, you can only request this after 60 seconds.');
    if (!u) u = await newUser(email, { meta: cleanMeta(details || {}), confirmed: false });
    await emailLink(u, 'magiclink', redirectTo, `Your ${config.siteName} sign-in link`, `Open this link to sign in to ${config.siteName}:`);
    return {};
  }

  async function recover({ email, redirectTo }) {
    email = normEmail(email);
    if (!okEmail(email)) throw new ApiError(400, 'Please enter a valid email address.');
    if (!(await limit('recover:' + email, 1, 60))) throw new ApiError(429, 'For security purposes, you can only request this after 60 seconds.');
    const u = await findUser({ email });
    if (u) await emailLink(u, 'recovery', redirectTo, `Reset your ${config.siteName} password`, 'Open this link to choose a new password:');
    return {}; // same answer whether or not the account exists
  }

  // the link in the email: signs the person in once; returns the address to send them back to (session in the #hash)
  async function verifyLink({ token, redirect_to, type }) {
    const doc = await EmailLink.findOneAndDelete({ tokenHash: sha256(token || '') }).lean();
    const back = (doc && doc.redirectTo) || safeRedirect(redirect_to);
    if (!doc || doc.expiresAt < now()) return back + '#error=access_denied&error_code=otp_expired&error_description=' + encodeURIComponent('Email link is invalid or has expired') + (type === 'recovery' ? '&type=recovery' : '');
    await User.updateOne({ _id: doc.userId, emailConfirmedAt: null }, { $set: { emailConfirmedAt: now() } });
    await User.updateOne({ _id: doc.userId, emailVerifiedAt: null }, { $set: { emailVerifiedAt: now() } });
    const u = await findUser({ _id: doc.userId });
    if (!u) return back + '#error=access_denied&error_description=' + encodeURIComponent('Account not found');
    const s = await session(u);
    const q = new URLSearchParams({ signed_in: '1', expires_at: String(s.expiresAt), type: LINK_TYPE[doc.purpose] || doc.purpose });
    return { url: back + '#' + q.toString(), session: s };
  }

  /* ---------- staff logins (Admin → Users) ---------- */
  // the account that becomes staff: made here, or the one with this email → { user, passwordKept, invite }
  async function staffAccount({ email, fullName, password, byUserId }) {
    email = normEmail(email);
    if (!okEmail(email)) throw new ApiError(400, 'Please enter a valid email address.');
    if (password && !pwOk(password)) throw new ApiError(400, PASSWORD_RULE);
    const u = await findUser({ email });
    if (!u) {
      const name = String(fullName || '').trim().slice(0, 120);
      if (!name) throw new ApiError(400, 'Please enter the name.');
      return { user: await newUser(email, { password, meta: { fullName: name }, confirmed: true }), passwordKept: false, invite: !password };
    }
    if (String(u._id) === String(byUserId)) throw new ApiError(400, 'You cannot change your own role.', 'own_account');
    const proven = !!u.emailVerifiedAt || (u.linkedAccounts || []).some((a) => providerOf(a) === 'google') || await StaffMember.exists({ userId: u._id });
    if (proven) return { user: u, passwordKept: true, invite: false, proven };
    // anyone can sign up with any address: a password nobody proved must not open Admin
    await User.updateOne({ _id: u._id }, { $set: { passwordHash: password ? await hashPassword(password) : null, emailConfirmedAt: u.emailConfirmedAt || now() } });
    await Promise.all([LoginSession.deleteMany({ userId: u._id }), EmailLink.deleteMany({ userId: u._id })]);
    return { user: u, passwordKept: false, invite: !password };
  }
  // → was the email sent (the login is saved either way; "Forgot password?" sends a link again)
  async function inviteStaff(u, redirectTo) {
    try { await emailLink(u, 'recovery', redirectTo, `Your ${config.siteName} staff login`, 'You have been given a staff login. Open this link to choose your password:'); return true; } catch { return false; }
  }

  async function getUser(uid) {
    const u = await findUser({ _id: toObjectId(uid) });
    if (!u) throw new ApiError(401, 'User not found');
    return account(u);
  }

  async function updateUser(uid, body, keepToken) {
    const set = {};
    if (body.password !== undefined) {
      if (!pwOk(body.password)) throw new ApiError(400, PASSWORD_RULE);
      set.passwordHash = await hashPassword(body.password);
    }
    const id = toObjectId(uid);
    const u0 = await findUser({ _id: id });
    if (!u0) throw new ApiError(401, 'User not found');
    if (body.details) Object.assign(set, metadataFields(Object.assign(metadataOf(u0), cleanMeta(body.details))));
    if (Object.keys(set).length) await User.updateOne({ _id: id }, { $set: set });
    // a new password signs out every other device (their saved logins stop working)
    if (set.passwordHash) await LoginSession.deleteMany({ userId: id, ...(keepToken ? { tokenHash: { $ne: sha256(keepToken) } } : {}) });
    return account(await findUser({ _id: id }));
  }

  async function logout(ctx, { refreshToken } = {}, scope) {
    if (refreshToken) await LoginSession.deleteOne({ tokenHash: sha256(refreshToken) });
    if (ctx.uid && scope === 'global') await LoginSession.deleteMany({ userId: toObjectId(ctx.uid) });
  }

  return { context, limit, safeRedirect, loginOptions, signup, passwordLogin, refresh, google, googleIdentity, otp, recover, verifyLink, getUser, updateUser, logout, staffAccount, inviteStaff };
}
