// Load the Google and job role program pages (collection courses), jobs, hackathons,
// search results and coupons from data/website/*.json into MongoDB. The portal's courses: seed-courses.js.
//   npm run seed:website             adds entries that are missing (changes made by staff are kept)
//   npm run seed:website -- --force  puts every entry in the files back as it is there (staff changes to them are lost)
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Course, JobOpening, Hackathon, SearchEntry, Coupon } from '../src/models/index.js';

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'website');
// file → collection, and the fields that name one entry
const FILES = [
  ['courses', Course, ['courseNumber']],
  ['jobs', JobOpening, ['listingType', 'jobCode']],
  ['hackathons', Hackathon, ['hackathonCode']],
  ['search', SearchEntry, ['entryCode']],
  ['coupons', Coupon, ['couponCode']],
];

export async function seedWebsite({ force = false, quiet = false } = {}) {
  const now = new Date();
  let added = 0, replaced = 0, total = 0;
  for (const [file, Model, keys] of FILES) {
    const rows = JSON.parse(readFileSync(join(DATA, file + '.json'), 'utf8'));
    const r = await Model.bulkWrite(rows.map((row) => {
      const filter = Object.fromEntries(keys.map((k) => [k, row[k]]));
      const doc = { ...row, ...(Model === Course ? { isHidden: false, isDeleted: false } : { isActive: true }), updatedAt: now };
      for (const k of keys) delete doc[k]; // the filter sets these on a new entry
      const update = force ? { $set: doc, $setOnInsert: { createdAt: now } } : { $setOnInsert: { ...doc, createdAt: now } };
      return { updateOne: { filter, update, upsert: true } };
    }));
    added += r.upsertedCount; replaced += r.modifiedCount; total += rows.length;
    if (!quiet) console.log(`${Model.collection.collectionName.padEnd(18)} ${r.upsertedCount} added, ${r.modifiedCount} replaced, ${rows.length - r.upsertedCount - r.modifiedCount} kept as they are`);
  }
  return { added, replaced, total };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDotEnv, readConfig } = await import('../src/config/env.js');
  const { connect } = await import('../src/config/database.js');
  loadDotEnv();
  const config = readConfig();
  const { client } = await connect(config.mongoUri, config.dbName);
  try { await seedWebsite({ force: process.argv.includes('--force') }); } finally { await client.close(); }
}
