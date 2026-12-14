// Load the courses (with their S3 lesson links) from data/courses.json into MongoDB (collection courses).
//   npm run seed             adds courses that are not in the database yet (Admin edits are kept)
//   npm run seed -- --force  overwrites every course with the file (Admin edits to those courses are lost)
// Public page fields (address, picture, text) of the courses come from data/website/course-pages.json. They are also added
// to courses that are already in the database but never had a page address.
// data/courses.json is made from the portal's course files with:  node scripts/export-courses.mjs  (in the portal folder)
// It is in the same flat shape as MongoDB: [{ courseNumber, title, category, fee, curriculum: [{ lessons }] … }]
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Course } from '../src/models/index.js';
import { splitParts, saveParts } from '../src/models/course-parts.js';
import { ObjectId } from '../src/utils/ids.js';

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const FILE = join(DATA, 'courses.json');
const PAGES = join(DATA, 'website', 'course-pages.json');

export async function seedCourses({ force = false, quiet = false, file = FILE } = {}) {
  const rows = JSON.parse(readFileSync(file, 'utf8'));
  const pages = new Map(JSON.parse(readFileSync(PAGES, 'utf8')).map(({ courseNumber, ...p }) => [courseNumber, p]));
  let added = 0, replaced = 0;
  for (const r of rows) {
    const { courseNumber, ...content } = r;
    const page = { courseType: 'portal', sortOrder: 100 + courseNumber, ...pages.get(courseNumber) };
    const old = await Course.findOne({ courseNumber }, { _id: 1 }).lean();
    if (old && !force) { // Admin edits are kept
      await Course.updateOne({ _id: old._id, courseType: { $exists: false }, slug: { $exists: false } }, { $set: page });
      continue;
    }
    const courseId = old ? old._id : new ObjectId();
    const { course, parts } = splitParts(content, courseId, courseNumber);
    await Course.collection.replaceOne({ _id: courseId }, { courseNumber, ...course, ...page, isDeleted: false, isBuiltIn: true, updatedAt: new Date(), updatedBy: null }, { upsert: true });
    await saveParts(courseId, parts);
    if (old) replaced++; else added++;
  }
  if (!quiet) console.log(`Courses: ${added} added, ${replaced} replaced, ${rows.length - added - replaced} kept as they are.`);
  return { added, replaced, total: rows.length };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDotEnv, readConfig } = await import('../src/config/env.js');
  const { connect } = await import('../src/config/database.js');
  loadDotEnv();
  const config = readConfig();
  const { client } = await connect(config.mongoUri, config.dbName);
  try { await seedCourses({ force: process.argv.includes('--force') }); } finally { await client.close(); }
}
