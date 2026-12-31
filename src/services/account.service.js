// Sign-in accounts for the portal: GET / DELETE /rest/v1/login-accounts and POST /rest/v1/confirm-password-setup
import { Ambassador, User, LearnerProfile, StaffMember, STAFF_ROLES, StudentRecord } from '../models/index.js';
import { ApiError } from '../utils/api-error.js';
import { toObjectId } from '../utils/ids.js';
import { iso } from '../utils/helpers.js';
import { eraseAccounts } from './account-erase.js';

// the code of a coordinator works only while they are one
const coordinatorCode = (userId, isOn) => Ambassador.updateOne({ learnerUserId: userId, ambassadorType: 'coordinator' }, { $set: { status: isOn ? 'active' : 'paused', updatedAt: new Date() } });

export function createAccountService({ auth }) {
  return {
    // Admin → Users: a staff login and its role (admins only: routes/data.routes.js)
    saveStaff: async (ctx, { email, fullName, role, password, redirectTo }) => {
      if (!STAFF_ROLES.includes(role)) throw new ApiError(400, 'Choose a role.', 'bad_request');
      const { user, passwordKept, invite, proven } = await auth.staffAccount({ email, fullName, password, byUserId: ctx.uid });
      await StaffMember.updateOne({ userId: user._id }, { $set: { role, ...(proven ? {} : { loginsAfter: new Date() }) }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
      await coordinatorCode(user._id, role === 'coordinator');
      const emailSent = invite ? await auth.inviteStaff(user, redirectTo) : null; // null: no email needed
      return { id: String(user._id), email: user.email, role, passwordKept, emailSent };
    },
    removeStaff: async (ctx, id) => {
      const userId = toObjectId(id);
      if (userId && String(userId) === String(ctx.uid)) throw new ApiError(400, 'You cannot remove your own access.', 'own_account');
      if (!userId || !(await StaffMember.deleteOne({ userId })).deletedCount) throw new ApiError(404, 'This staff login is no longer there', 'not_found');
      await coordinatorCode(userId, false);
      return { id: String(userId) };
    },

    // a student saved a password: kept on their student record (Admin → Learners shows "Has login")
    confirmPasswordSetup: async (ctx) => {
      if (!ctx.uid || !ctx.email) return 0;
      const now = new Date();
      return (await StudentRecord.updateMany({ email: ctx.email }, { $set: { loginMethod: 'password', passwordSetAt: now, updatedAt: now } })).modifiedCount;
    },

    // Admin → Learners / Users → Delete: { emails } → { erased, kept } (staff accounts are always kept)
    eraseAccounts: async (ctx, body) => {
      if (!(await ctx.isStaff())) throw new ApiError(403, 'staff only', '42501');
      const emails = body && body.emails;
      if (!Array.isArray(emails) || !emails.length || emails.length > 500 || !emails.every((e) => typeof e === 'string' && e.trim())) throw new ApiError(400, 'Send the emails to delete: { "emails": [ … ] }', 'bad_request');
      return eraseAccounts(emails, { byUserId: ctx.uid });
    },

    // Admin → Users: every sign-in account (no passwords). Staff only.
    loginAccounts: async (ctx) => {
      if (!(await ctx.isStaff())) throw new ApiError(403, 'staff only', '42501');
      const [users, profiles, staff] = await Promise.all([
        User.find({}, { passwordHash: 0 }).sort({ createdAt: -1 }).lean(),
        LearnerProfile.find({}, { userId: 1, fullName: 1, phone: 1 }).lean(),
        StaffMember.find({}).lean(),
      ]);
      const P = new Map(profiles.map((p) => [String(p.userId), p])), S = new Map(staff.map((s) => [String(s.userId), s.role]));
      return users.map((u) => {
        const id = String(u._id), p = P.get(id) || {};
        return { id, email: u.email, fullName: p.fullName || u.fullName || null, phone: p.phone || u.phone || null,
          signInMethod: u.signInMethod || 'email', createdAt: iso(u.createdAt), lastSignInAt: iso(u.lastSignInAt),
          emailConfirmedAt: iso(u.emailConfirmedAt), staffRole: S.get(id) || null };
      });
    },
  };
}
