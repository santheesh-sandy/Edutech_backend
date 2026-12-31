// Make an account staff (Admin dashboard access):  npm run make-admin -- someone@ingageedutech.com [admin|mentor|coordinator|industry]
// The person signs up on the site first (or is migrated from the backend), then run this once.
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { User, StaffMember, STAFF_ROLES } from '../src/models/index.js';

loadDotEnv();
const [email, role = 'admin'] = process.argv.slice(2);
if (!email || !STAFF_ROLES.includes(role)) {
  console.error('Usage: npm run make-admin -- <email> [admin|mentor|coordinator|industry]');
  process.exit(1);
}
const config = readConfig();
const { client } = await connect(config.mongoUri, config.dbName);
try {
  const u = await User.findOne({ email: email.trim().toLowerCase() }).lean();
  if (!u) { console.error(`No account for ${email}. Sign up on the site with this email first.`); process.exitCode = 1; }
  else {
    await StaffMember.updateOne({ userId: u._id }, { $set: { role }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
    console.log(`${u.email} is now ${role}.`);
  }
} finally { await client.close(); }
