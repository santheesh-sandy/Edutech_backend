// Student and Faculty Ambassadors: join, their own login, the members who signed up with their link and how far each one
// has learned; for staff: the list, and approving or pausing. Login: email + password, Google, or the learner account they have already;
// it is a signed cookie of its own (utils/cookies.js AMBASSADOR). A learner opens it inside the student dashboard, with no second login.
import jwt from 'jsonwebtoken';
import { randomBytes, randomInt } from 'node:crypto';
import { Ambassador, AMBASSADOR_TYPES, AMBASSADOR_STATUSES, User, LearnerProfile, LearnerEnrollment, OnlinePayment } from '../models/index.js';
import { hashPassword, passwordMatches, PASSWORD_RULE } from './auth.service.js';
import { ambassadorMessage } from './ambassador-message.js';
import { ApiError } from '../utils/api-error.js';
import { toObjectId } from '../utils/ids.js';
import { sha256, now, normEmail, okEmail, pwOk, indianMobile } from '../utils/helpers.js';

const TITLE = { student: 'Student Ambassador', faculty: 'Faculty Ambassador', coordinator: 'Ambassador Coordinator' };
export const AMBASSADOR_LOGIN_SECONDS = 7 * 86400;
const JOIN_SECONDS = 3600; // known from Google or the learner account, still filling in the form
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I: easy to read out
const LETTER = { student: 'SA-', faculty: 'FA-', coordinator: 'CA-' };
const newCode = (type) => LETTER[type] + Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const bad = (message, code = 'invalid_fields') => new ApiError(400, message, code);

const view = (a) => ({ ambassadorType: a.ambassadorType, status: a.status, fullName: a.fullName, email: a.email, phone: a.phone, college: a.college,
  department: a.department || '', referralCode: a.status === 'active' ? a.referralCode : null, createdAt: a.createdAt });

// the ambassador account of a learner: the one linked to the login, else the one with the same email
export const ambassadorOf = async (userId, email) => (await Ambassador.findOne({ learnerUserId: toObjectId(userId) }).lean()) || (await Ambassador.findOne({ email: normEmail(email) }).lean());
// for the student dashboard's menu (data.service learnerDashboard): null when the learner is not an ambassador
export async function ambassadorBadge({ uid, email }) {
  const a = await ambassadorOf(uid, email);
  return a ? { ambassadorType: a.ambassadorType, status: a.status } : null;
}

// the ambassador a referral code belongs to, while active (auth.service saves it on the new account)
export async function referrerOf(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^[SFC]A-[A-Z0-9]{6}$/.test(c)) return null;
  const a = await Ambassador.findOne({ referralCode: c, status: 'active' }, { _id: 1 }).lean();
  return a ? a._id : null;
}

// a code typed where a course is bought → the ambassador, or an error that says why not. The account keeps its first ambassador.
export async function referralFor(code, { uid, email } = {}) {
  const id = await referrerOf(code);
  if (!id) throw new ApiError(400, 'This referral code is not valid.', 'invalid_referral');
  const a = await Ambassador.findById(id, { fullName: 1, ambassadorType: 1, referralCode: 1, email: 1, learnerUserId: 1 }).lean();
  if (a.email === normEmail(email) || (uid && String(a.learnerUserId) === String(uid))) throw new ApiError(400, 'You cannot use your own referral code.', 'own_referral');
  const u = toObjectId(uid) && await User.findById(toObjectId(uid), { referredBy: 1 }).lean();
  if (u && u.referredBy && String(u.referredBy) !== String(id)) throw new ApiError(400, 'Your account is already linked to another ambassador. Please remove the referral code.', 'already_referred');
  return a;
}
// a paid order with a code: its buyer becomes a member, unless they already are one. No account yet: paidReferral at sign-up.
export async function linkBuyer(order) {
  if (order.referredBy) await User.updateOne({ email: normEmail(order.email), referredBy: null }, { $set: { referredBy: order.referredBy, referredAt: now() } });
}
export async function paidReferral(email) {
  const o = await OnlinePayment.findOne({ email, status: 'paid', referredBy: { $type: 'objectId' } }, { referredBy: 1 }).sort({ completedAt: 1 }).lean();
  return o ? o.referredBy : null;
}

export function createAmbassadorService({ config, auth, mailer }) {
  // the password hash is part of the token: a new password ends every login made before
  const mark = (a) => sha256(a.passwordHash || a.googleAccountId || String(a.learnerUserId || '')).slice(0, 16);
  const sign = (claims, seconds) => jwt.sign(claims, config.jwtSecret, { algorithm: 'HS256', expiresIn: seconds });
  // what a token of ours says; null when it is missing, expired or made for something else
  const claimsOf = (token, role) => { try { const p = jwt.verify(String(token || ''), config.jwtSecret, { algorithms: ['HS256'] }); return p.role === role ? p : null; } catch { return null; } };
  const signIn = async (a) => {
    await Ambassador.updateOne({ _id: a._id }, { $set: { lastSignInAt: now() } });
    return { token: sign({ sub: String(a._id), role: 'ambassador', mark: mark(a) }, AMBASSADOR_LOGIN_SECONDS), ambassador: view(a) };
  };
  async function allow(key, max, seconds) {
    if (!(await auth.limit(key, max, seconds))) throw new ApiError(429, 'Too many attempts. Wait a few minutes and try again.', 'too_many');
  }

  function checkType(a, type) {
    if (AMBASSADOR_TYPES.includes(type) && a.ambassadorType !== type) throw new ApiError(403, `This is a ${TITLE[a.ambassadorType]} account. Please log in on the ${TITLE[a.ambassadorType]} page.`, 'other_type');
  }

  // joinToken (from google() or learner() below) stands for the email and the password
  async function join(b = {}, ip) {
    const g = b.joinToken ? claimsOf(b.joinToken, 'ambassador-join') : null;
    if (b.joinToken && !g) throw bad('Your sign-in has expired. Please start again.', 'join_expired');
    const type = b.ambassadorType, email = normEmail(g ? g.email : b.email), phone = indianMobile(b.phone);
    const d = { fullName: text(b.fullName, 120), college: text(b.college, 200), department: text(b.department, 160) };
    if (!AMBASSADOR_TYPES.includes(type)) throw bad('Choose Student or Faculty Ambassador.');
    if (d.fullName.length < 2) throw bad('Please enter your full name.');
    if (!okEmail(email)) throw bad('Please enter a valid email address.');
    if (!phone) throw bad('Please enter a 10-digit mobile number.');
    if (d.college.length < 2) throw bad('Please enter your college.');
    if (d.department.length < 2) throw bad('Please enter your department.');
    if (!g && !pwOk(b.password)) throw bad(PASSWORD_RULE);
    await allow('ambjoin:' + (ip || ''), 10, 3600);
    const taken = () => new ApiError(409, 'This email already has an ambassador account. Please log in.', 'already_registered');
    if (await Ambassador.exists({ email })) throw taken();
    const doc = { ...d, ambassadorType: type, email, phone, ...(g ? { [g.via]: g.sub, ...(g.proven ? { emailVerifiedAt: now() } : {}) } : { passwordHash: await hashPassword(b.password) }), status: 'pending', createdAt: now(), updatedAt: now() };
    let a;
    for (let i = 0; !a; i++) {
      try { a = (await Ambassador.create({ ...doc, referralCode: newCode(type) })).toObject(); } catch (e) {
        if (!e || e.code !== 11000 || i > 4) throw e;
        if (await Ambassador.exists({ email })) throw taken(); // else the code was taken: another one
      }
    }
    if (config.formNotifyTo) {
      mailer.send({ to: config.formNotifyTo, replyTo: email, subject: `[Website] ${TITLE[type]} request: ${d.fullName}`,
        text: [`Name: ${d.fullName}`, `Type: ${TITLE[type]}`, `Email: ${email}`, `Mobile: ${phone}`, `College: ${d.college}`, `Department: ${d.department}`, '', 'Approve it in Admin → Ambassadors.'].join('\n') })
        .catch((e) => console.error('ambassador request email failed:', e.message));
    }
    return signIn(a);
  }

  // the account of an email and its password
  async function byPassword(b, ip) {
    const email = normEmail(b.email);
    await allow('amblogin:' + email, 10, 300);
    await allow('ambloginip:' + (ip || ''), 60, 300);
    const a = await Ambassador.findOne({ email }).lean();
    if (a && !a.passwordHash) throw bad('This account has no password. Please continue with Google or your learner login, or use "Forgot password?" to set one.', 'no_password');
    if (!a || !(await passwordMatches(b.password, a.passwordHash))) throw bad('The email or password is not right.', 'invalid_credentials');
    return a;
  }
  async function login(b = {}, ip) {
    const a = await byPassword(b, ip);
    checkType(a, b.ambassadorType);
    return signIn(a);
  }

  // Continue with Google: logs in, or (no account yet) gives the name, email and a token for the join form
  async function google(b = {}, ip) {
    await allow('ambloginip:' + (ip || ''), 60, 300);
    const who = await auth.googleIdentity(b);
    const a = await Ambassador.findOne({ email: who.email }).lean();
    if (!a) return joinForm('googleAccountId', who.googleAccountId, true, { email: who.email, fullName: who.fullName });
    checkType(a, b.ambassadorType);
    return signIn(a.googleAccountId && a.emailVerifiedAt ? a : await link(a, 'googleAccountId', who.googleAccountId));
  }

  // no account yet: what is known for the join form, and a token that stands for this sign-in
  const joinForm = (via, id, proven, known) => ({ join: { ...known, joinToken: sign({ sub: String(id), role: 'ambassador-join', via, proven, email: known.email }, JOIN_SECONDS) } });
  // another way to log in to the account of a proven email. What was set before the email was proven may be someone else's, so it stops working.
  function link(a, via, id) {
    const before = Object.fromEntries(['passwordHash', 'googleAccountId', 'learnerUserId'].filter((k) => k !== via).map((k) => [k, '']));
    return Ambassador.findOneAndUpdate({ _id: a._id }, { $set: { [via]: id, emailVerifiedAt: a.emailVerifiedAt || now(), updatedAt: now() }, ...(a.emailVerifiedAt ? {} : { $unset: before }) }, { returnDocument: 'after' }).lean();
  }

  // a learner who is logged in: no second login. The same answers as google(). An ambassador account made with another
  // email, or before the email was proven, is connected once with its email and password; after that the learner login opens it.
  async function learner(ctx, b = {}, ip) {
    const u = await User.findById(toObjectId(ctx.uid), { email: 1, fullName: 1, phone: 1, emailVerifiedAt: 1 }).lean();
    if (!u) throw new ApiError(401, 'Please log in', 'no_session');
    const a = await ambassadorOf(u._id, u.email), linked = a && String(a.learnerUserId) === String(u._id);
    if (b.password && !linked) {
      const mine = await byPassword(b, ip);
      return signIn(await Ambassador.findOneAndUpdate({ _id: mine._id }, { $set: { learnerUserId: u._id, updatedAt: now() } }, { returnDocument: 'after' }).lean());
    }
    if (!a) {
      const p = (await LearnerProfile.findOne({ userId: u._id }, { fullName: 1, phone: 1, college: 1 }).lean()) || {};
      return joinForm('learnerUserId', u._id, !!u.emailVerifiedAt, { email: u.email, fullName: p.fullName || u.fullName || '', phone: p.phone || u.phone || '', college: p.college || '' });
    }
    checkType(a, b.ambassadorType);
    if (linked) return signIn(a);
    // same email, but nobody has shown yet that it belongs to this learner
    if (!u.emailVerifiedAt) throw new ApiError(403, 'Your email already has an ambassador account. Please enter its password once to connect it.', 'email_not_proven');
    return signIn(await link(a, 'learnerUserId', u._id));
  }

  // the ambassador of a login cookie; the record is read every time, so pausing works at once
  async function current(token) {
    const p = claimsOf(token, 'ambassador');
    const a = p && toObjectId(p.sub) ? await Ambassador.findById(p.sub).lean() : null;
    if (!a || p.mark !== mark(a)) throw new ApiError(401, 'Please log in', 'no_session');
    return a;
  }

  // the referral box at checkout
  async function referral(ctx, code, ip) {
    await allow('ambref:' + (ip || ''), 30, 300);
    const a = await referralFor(code, ctx);
    return { referralCode: a.referralCode, fullName: a.fullName, ambassadorType: a.ambassadorType };
  }

  async function forgot(b = {}) {
    const email = normEmail(b.email);
    if (!okEmail(email)) throw bad('Please enter a valid email address.');
    await allow('ambforgot:' + email, 3, 900);
    const a = await Ambassador.findOne({ email, ambassadorType: { $in: AMBASSADOR_TYPES } }).lean();
    if (!a) return { ok: true }; // the same answer whether or not the account exists
    const token = randomBytes(32).toString('base64url');
    await Ambassador.updateOne({ _id: a._id }, { $set: { resetTokenHash: sha256(token), resetExpiresAt: new Date(Date.now() + 864e5) } });
    // the token is in the #hash: it never reaches a server log
    const link = `${new URL(auth.safeRedirect(b.pageUrl)).origin}/${a.ambassadorType}-ambassador#reset=${token}`;
    try {
      await mailer.send({ to: email, subject: `Reset your ${config.siteName} ambassador password`, text: `Open this link to choose a new password:\n\n${link}\n\nIt works once, for 24 hours. If you did not ask for it, ignore this email.` });
    } catch (e) {
      console.error('ambassador reset email failed:', e.message);
      throw new ApiError(500, 'We could not send the email right now. Please try again later or contact us.', 'email_not_sent');
    }
    return { ok: true };
  }

  async function resetPassword(b = {}) {
    if (!pwOk(b.password)) throw bad(PASSWORD_RULE);
    const a = await Ambassador.findOneAndUpdate({ resetTokenHash: sha256(b.token || ''), resetExpiresAt: { $gt: now() } },
      { $set: { passwordHash: await hashPassword(b.password), emailVerifiedAt: now(), updatedAt: now() }, $unset: { resetTokenHash: '', resetExpiresAt: '' } }, { returnDocument: 'after' }).lean();
    if (!a) throw bad('This link has expired or was already used. Ask for a new one.', 'link_expired');
    return { ambassadorType: a.ambassadorType, email: a.email };
  }

  // who signed up with the link or bought with the code, newest first, with each course's progress. Only what an ambassador needs to follow
  // learning: no email, phone or payment.
  async function membersOf(ambassadorId) {
    const users = await User.find({ referredBy: ambassadorId }, { fullName: 1, createdAt: 1, referredAt: 1, lastSignInAt: 1 }).lean();
    const since = (u) => u.referredAt || u.createdAt;
    users.sort((a, b) => since(b) - since(a));
    const enrolled = await LearnerEnrollment.find({ userId: { $in: users.map((u) => u._id) } }, { userId: 1, courseTitle: 1, courseNumber: 1, progressPercent: 1, status: 1 }).sort({ createdAt: 1 }).lean();
    const by = new Map();
    for (const e of enrolled) by.set(String(e.userId), [...(by.get(String(e.userId)) || []), e]);
    const members = users.map((u) => {
      const courses = (by.get(String(u._id)) || []).map((e) => ({ courseTitle: e.courseTitle || 'Course ' + e.courseNumber, progressPercent: Math.max(0, Math.min(100, Math.round(+e.progressPercent || 0))), isCompleted: e.status === 'completed' }));
      const status = !courses.length ? 'joined' : courses.every((c) => c.isCompleted) ? 'completed' : 'learning';
      return { memberId: String(u._id), fullName: u.fullName || 'Learner', joinedOn: since(u), lastSignInAt: u.lastSignInAt || null, status, courses,
        progressPercent: courses.length ? Math.round(courses.reduce((n, c) => n + c.progressPercent, 0) / courses.length) : 0 };
    });
    const learners = members.filter((m) => m.courses.length), count = (s) => members.filter((m) => m.status === s).length;
    return { totals: { members: members.length, learning: count('learning'), completed: count('completed'),
      averageProgress: learners.length ? Math.round(learners.reduce((n, m) => n + m.progressPercent, 0) / learners.length) : 0 }, members };
  }
  async function myMembers(a) {
    if (a.status !== 'active') throw new ApiError(403, a.status === 'paused' ? 'Your ambassador account is paused.' : 'Your request is waiting for approval.', 'not_active');
    return membersOf(a._id);
  }

  /* ---------- staff: Admin → Ambassadors ---------- */
  // a coordinator has one code of their own, like a student ambassador. Made the first time they open the page.
  async function ownCode(ctx) {
    const u = await User.findById(toObjectId(ctx.uid), { email: 1, fullName: 1 }).lean();
    for (let i = 0; ; i++) {
      const a = await ambassadorOf(u._id, u.email);
      if (a) return a;
      try {
        await Ambassador.create({ ambassadorType: 'coordinator', status: 'active', referralCode: newCode('coordinator'), email: u.email, learnerUserId: u._id, fullName: u.fullName || 'Ambassador Coordinator', phone: '', college: config.siteName, department: '', approvedAt: now(), createdAt: now(), updatedAt: now() });
      } catch (e) { if (!e || e.code !== 11000 || i > 4) throw e; } // made at the same moment, or the code was taken
    }
  }
  async function list(ctx) {
    const mine = (await ctx.staffRole()) === 'coordinator' ? String((await ownCode(ctx))._id) : '';
    const [rows, counts, learners] = await Promise.all([
      Ambassador.find({}, { passwordHash: 0, resetTokenHash: 0, resetExpiresAt: 0 }).sort({ createdAt: -1 }).lean(),
      User.aggregate([{ $match: { referredBy: { $type: 'objectId' } } }, { $group: { _id: '$referredBy', n: { $sum: 1 } } }]),
      User.find({ email: { $in: await Ambassador.distinct('email') } }, { email: 1 }).lean(),
    ]);
    const learning = new Set(learners.map((u) => u.email));
    const n = new Map(counts.map((c) => [String(c._id), c.n]));
    return rows.filter((a) => !mine || a.ambassadorType !== 'coordinator' || String(a._id) === mine).map((a) => ({ ...view(a), id: String(a._id), isMine: String(a._id) === mine, referralCode: a.referralCode, lastSignInAt: a.lastSignInAt || null, welcomeSentAt: a.welcomeSentAt || null, memberCount: n.get(String(a._id)) || 0, isLearner: learning.has(a.email) }));
  }
  async function find(id) {
    const a = toObjectId(id) && await Ambassador.findById(toObjectId(id)).lean();
    if (!a) throw new ApiError(404, 'This ambassador is no longer there', 'not_found');
    return a;
  }
  async function setStatus(ctx, id, b = {}) {
    if (!AMBASSADOR_STATUSES.includes(b.status) || b.status === 'pending') throw bad('Choose active or paused.', 'bad_request');
    const a = await find(id);
    await Ambassador.updateOne({ _id: a._id }, { $set: { status: b.status, updatedBy: toObjectId(ctx.uid), updatedAt: now(), ...(b.status === 'active' && !a.approvedAt ? { approvedAt: now() } : {}) } });
    // approved: tell the ambassador (once). The approval is saved even when the email cannot be sent.
    if (b.status === 'active' && !a.approvedAt) {
      const page = `${new URL(auth.safeRedirect(b.pageUrl)).origin}/${a.ambassadorType}-ambassador`;
      mailer.send({ to: a.email, subject: `You are now an ${config.siteName} ${TITLE[a.ambassadorType]}`, text: `Hello ${a.fullName},\n\nYour request is approved. Log in to get your referral link and see who joins with it:\n\n${page}\n\nAre you an InGage learner? Log in to your dashboard and open "Ambassador" in the menu. You do not need a second password.\n\n${config.siteName}` })
        .catch((e) => console.error('ambassador approval email failed:', e.message));
    }
    return { id: String(a._id), status: b.status };
  }
  // the welcome message of an approved ambassador: read it first (also for WhatsApp), then email it
  async function messageOf(id, pageUrl) {
    const a = await find(id);
    if (a.ambassadorType === 'coordinator') throw bad('This code belongs to the coordinator.', 'bad_request');
    if (a.status !== 'active') throw new ApiError(409, 'This ambassador is not active, so the link does not work yet.', 'not_active');
    return { a, m: ambassadorMessage({ company: config.siteName, origin: new URL(auth.safeRedirect(pageUrl)).origin, ambassadorType: a.ambassadorType, referralCode: a.referralCode }) };
  }
  const message = async (id, pageUrl) => (await messageOf(id, pageUrl)).m;
  async function sendMessage(id, pageUrl) {
    const { a, m } = await messageOf(id, pageUrl);
    await allow('ambwelcome:' + a._id, 3, 3600);
    try { await mailer.send({ to: a.email, ...m }); } catch (e) {
      console.error('ambassador welcome email failed:', e.message);
      throw new ApiError(502, 'The email could not be sent. Please try again later.', 'email_not_sent');
    }
    const welcomeSentAt = now();
    await Ambassador.updateOne({ _id: a._id }, { $set: { welcomeSentAt } });
    return { id: String(a._id), welcomeSentAt };
  }
  const membersForStaff = async (id) => membersOf((await find(id))._id);

  return { join, login, google, learner, current, referral, view, forgot, resetPassword, myMembers, list, setStatus, message, sendMessage, membersForStaff };
}
