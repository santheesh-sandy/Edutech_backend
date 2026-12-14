// Try the backend without installing MongoDB: a temporary in-memory database (everything is lost when it stops).
//   npm run dev:memory        (first run downloads a MongoDB binary, about 100 MB)
// Signs up admin@ingage.test with password Admin12345 and makes it staff, so Admin can be tested at once.
import { MongoMemoryServer } from 'mongodb-memory-server';
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { createApp } from '../src/app.js';
import { StaffMember } from '../src/models/index.js';
import { toObjectId } from '../src/utils/ids.js';

loadDotEnv();
const mongo = await MongoMemoryServer.create();
const config = readConfig({ ...process.env, MOCK_AI: process.env.MOCK_AI || '1' });
await connect(mongo.getUri(), 'ingageEdutechDev');
if (process.env.SEED !== '0') {
  await (await import('./seed-courses.js')).seedCourses({ quiet: true });
  await (await import('./seed-website.js')).seedWebsite({ quiet: true });
}
const { app } = createApp({ config });
app.listen(config.port, async () => {
  const r = await fetch(`http://127.0.0.1:${config.port}/auth/v1/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@ingage.test', password: 'Admin12345', details: { fullName: 'Test Admin' } }) });
  const j = await r.json();
  if (j.user) await StaffMember.create({ userId: toObjectId(j.user.id), role: 'admin', createdAt: new Date() });
  console.log(`InGage backend (in-memory MongoDB) → ${config.publicUrl}`);
  console.log('Test admin: admin@ingage.test / Admin12345   ·   allowed sites: ' + config.allowedOrigins.join(', '));
});
