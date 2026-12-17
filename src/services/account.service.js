// Sign-in accounts for the portal: GET /rest/v1/login-accounts and POST /rest/v1/confirm-password-setup
import { User, LearnerProfile, StaffMember, CareerHubRecord } from '../models/index.js';
import { ApiError } from '../utils/api-error.js';
import { iso } from '../utils/helpers.js';

export function createAccountService() {
  return {
    // a student saved a password: the date is kept on their records (Admin → Students / Users show "Has login").
    // A registration's status stays Verified (the old "Invited" / "Password created" steps are gone: those become Verified).
    confirmPasswordSetup: async (ctx) => {
      if (!ctx.uid || !ctx.email) return 0;
      const at = new Date().toISOString();
      const a = await CareerHubRecord.updateMany({ recordType: 'registration', email: ctx.email, isDeleted: false, status: { $in: ['verified', 'invited', 'password'] } },
        { $set: { status: 'verified', 'details.passwordAt': at, updatedAt: new Date() } });
      await CareerHubRecord.updateMany({ recordType: { $in: ['student', 'user'] }, email: ctx.email, isDeleted: false },
        { $set: { 'details.loginMethod': 'password', 'details.passwordAt': at, updatedAt: new Date() } });
      return a.modifiedCount;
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
