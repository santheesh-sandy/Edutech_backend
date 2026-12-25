// Opens a course before its start date for one enrolled learner; everyone else still waits for the date.
//   npm run open-early -- <email> <course number>          open it now
//   npm run open-early -- <email> <course number> --undo   wait for the start date again
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { User, LearnerEnrollment } from '../src/models/index.js';

const [email, number] = process.argv.slice(2).filter((x) => !x.startsWith('--')), undo = process.argv.includes('--undo');
if (!email || !Number.isInteger(+number)) { console.error('Use: npm run open-early -- <email> <course number> [--undo]'); process.exit(1); }
loadDotEnv();
const config = readConfig();
const { client } = await connect(config.mongoUri, config.dbName);
let code = 0;
try {
  const user = await User.findOne({ email: email.trim().toLowerCase() }, { _id: 1 }).lean();
  const e = user && await LearnerEnrollment.findOneAndUpdate({ userId: user._id, courseNumber: +number }, undo ? { $unset: { opensEarly: 1 } } : { $set: { opensEarly: true } }).lean();
  if (e) console.log(`${e.courseTitle}: ${undo ? 'waits for the start date again' : 'open now'} for ${email}`);
  else { code = 1; console.error(user ? 'This learner is not enrolled in course ' + number : 'No account with the email ' + email); }
} finally { await client.close(); }
process.exit(code);
