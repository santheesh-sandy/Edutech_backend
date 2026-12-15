// MongoDB connection (Mongoose), indexes, and GridFS buckets for uploaded files.
import dns from 'node:dns';
import mongoose from 'mongoose';
import { ALL_MODELS } from '../models/index.js';

// the website's storage bucket names → GridFS bucket names in MongoDB (collections <name>.files / <name>.chunks)
export const BUCKET_NAMES = { resumes: 'resumeFiles', 'course-media': 'courseMediaFiles', receipts: 'paymentReceiptFiles', 'form-files': 'formAttachmentFiles' };
export const BUCKETS = Object.keys(BUCKET_NAMES);

// Atlas "mongodb+srv://" addresses need a DNS SRV lookup. Some PCs give Node a DNS server that refuses it
// (e.g. 127.0.0.1 from a VPN / DNS filter): then use DNS_SERVERS (default Cloudflare + Google) for lookups.
async function srvDns(uri) {
  const m = /^mongodb\+srv:\/\/(?:[^@/]*@)?([^/?]+)/.exec(uri);
  if (!m) return;
  try { await dns.promises.resolveSrv('_mongodb._tcp.' + m[1]); }
  catch {
    const servers = String(process.env.DNS_SERVERS || '1.1.1.1,8.8.8.8').split(',').map((x) => x.trim()).filter(Boolean);
    dns.setServers(servers);
    console.warn('DNS lookup for MongoDB failed with this computer\'s DNS; using ' + servers.join(', '));
  }
}

// returns { client, db, conn }: db is the native database (GridFS, tests), conn the Mongoose connection
export async function connect(uri, dbName) {
  if (mongoose.connection.readyState === 1) await mongoose.disconnect();
  await srvDns(uri);
  await mongoose.connect(uri, { dbName, autoIndex: false });
  // an index changed by hand in Atlas (e.g. set to "hidden") must not stop the server: warn and carry on
  await Promise.all(ALL_MODELS.map((m) => m.createIndexes().catch((e) => {
    if (e && (e.code === 85 || e.code === 86)) console.warn(`Index check skipped for "${m.collection.collectionName}": an index there was changed in Atlas (${String(e.message).slice(0, 90)}…). Make it visible again in Atlas → Collections → Indexes.`);
    // a unique index over data that already repeats (e.g. two assessments of one learner): the server still starts
    else if (e && e.code === 11000) console.warn(`Index check skipped for "${m.collection.collectionName}": a unique index cannot be built because some documents repeat (${String(e.message).slice(0, 120)}…). Remove the repeated documents, then restart.`);
    else throw e;
  })));
  const conn = mongoose.connection;
  return { client: { close: () => mongoose.disconnect() }, db: conn.db, conn };
}

export function bucket(name) {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET_NAMES[name] || name });
}
