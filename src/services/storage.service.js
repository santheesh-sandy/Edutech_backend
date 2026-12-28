// Uploaded files, kept in MongoDB GridFS. Three private buckets:
//   resumes       <user id>/resume.<pdf|docx|txt>   5 MB   owner uploads and reads; staff read
//   course-media  c<course id>/<file>               50 MB  staff upload; staff and learners enrolled in that course read
//   receipts      registration/<file>               5 MB   anyone uploads (fee payment form); staff read
// (Course videos and slides that are on Amazon S3 go through course.service.js / s3.service.js instead.)
// Files are never public: the site asks for a signed link that works for a limited time.
import jwt from 'jsonwebtoken';
import { bucket } from '../config/database.js';
import { hasEnrollment } from '../models/learner-enrollments.js';
import { toObjectId } from '../utils/ids.js';
import { ApiError } from '../utils/api-error.js';

const MB = 1024 * 1024;
const RULES = {
  resumes: {
    max: 5 * MB, upsert: true,
    mime: ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain'],
    upload: async (ctx, path) => !!ctx.uid && path.split('/')[0] === ctx.uid,
    read: async (ctx, path) => (!!ctx.uid && path.split('/')[0] === ctx.uid) || ctx.isStaff(),
  },
  'course-media': {
    max: 50 * MB, upsert: true,
    mime: ['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg', 'application/pdf', 'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/zip', 'image/png', 'image/jpeg', 'image/webp'], // materials: lab files and pictures
    upload: (ctx) => ctx.isStaff(),
    read: async (ctx, path) => {
      if (await ctx.isStaff()) return true;
      if (!ctx.uid) return false;
      const course = Number(path.split('/')[0].replace(/^c/, ''));
      return Number.isInteger(course) && hasEnrollment(toObjectId(ctx.uid), course);
    },
  },
  receipts: {
    max: 5 * MB, upsert: false,
    mime: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf'],
    upload: async (ctx, path) => path.split('/')[0] === 'registration',
    read: (ctx) => ctx.isStaff(),
  },
};

// the first bytes of a file must match the type it claims (a renamed program or web page is refused)
const SIGNATURES = {
  'application/pdf': [[0x25, 0x50, 0x44, 0x46]],
  'image/png': [[0x89, 0x50, 0x4e, 0x47]],
  'image/jpeg': [[0xff, 0xd8, 0xff]], 'image/jpg': [[0xff, 0xd8, 0xff]],
  'image/gif': [[0x47, 0x49, 0x46, 0x38]],
  'image/webp': [[0x52, 0x49, 0x46, 0x46]],
  'application/zip': [[0x50, 0x4b, 0x03, 0x04]],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': [[0x50, 0x4b, 0x03, 0x04]],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': [[0x50, 0x4b, 0x03, 0x04]],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': [[0x50, 0x4b, 0x03, 0x04]],
};
export function matchesType(type, body) {
  const sig = SIGNATURES[type];
  if (sig) return sig.some((s) => s.every((b, i) => body[i] === b));
  if (type === 'text/plain') return !body.subarray(0, 4096).includes(0) && !/<\s*(script|html|svg|iframe)/i.test(body.subarray(0, 4096).toString('utf8'));
  return true; // videos, older Office files: checked by type and size only
}

export function cleanPath(p) {
  const s = String(p || '').replace(/^\/+/, '');
  if (!s || s.length > 400 || s.split('/').some((x) => !x || x === '.' || x === '..') || /[\\\0]/.test(s)) throw new ApiError(400, 'Invalid file path', 'InvalidKey');
  return s;
}

export function createStorageService({ config, limit = async () => true }) {
  const rule = (b) => { const x = RULES[b]; if (!x) throw new ApiError(404, 'Bucket not found', 'NoSuchBucket'); return x; };

  async function upload(ctx, b, rawPath, { type, body, upsert, ip }) {
    const R = rule(b), path = cleanPath(rawPath);
    if (!(await R.upload(ctx, path))) throw new ApiError(403, 'new row violates row-level security policy', 'Unauthorized');
    if (!R.mime.includes(type)) throw new ApiError(415, `mime type ${type} is not supported`, 'InvalidMimeType');
    if (!body || !body.length) throw new ApiError(400, 'The file is empty', 'InvalidRequest');
    if (body.length > R.max) throw new ApiError(413, 'The object exceeded the maximum allowed size', 'EntityTooLarge');
    if (!matchesType(type, body)) throw new ApiError(415, 'The file content does not match its type', 'InvalidMimeType');
    // uploads without an account (payment receipts): a few per network per hour
    if (!ctx.uid && !(await limit('upload:' + (ip || '?'), 20, 3600))) throw new ApiError(429, 'Too many uploads from this network. Try again later.', 'TooManyRequests');
    const gb = bucket(b), old = await gb.find({ filename: path }).toArray();
    if (old.length && !(upsert && R.upsert)) throw new ApiError(409, 'The resource already exists', 'Duplicate');
    await new Promise((ok, bad) => {
      const up = gb.openUploadStream(path, { metadata: { contentType: type, owner: ctx.uid || null } });
      up.on('error', bad).on('finish', ok).end(body);
    });
    for (const f of old) await gb.delete(f._id);
    return { Key: `${b}/${path}`, path };
  }

  async function sign(ctx, b, rawPath, expiresIn) {
    const R = rule(b), path = cleanPath(rawPath);
    if (!(await R.read(ctx, path))) throw new ApiError(400, 'Object not found', 'not_found'); // same answer as a missing file
    const f = await bucket(b).find({ filename: path }).limit(1).toArray();
    if (!f.length) throw new ApiError(400, 'Object not found', 'not_found');
    const exp = Math.min(Math.max(+expiresIn || 3600, 10), 7 * 86400);
    const token = jwt.sign({ b, p: path }, config.jwtSecret, { algorithm: 'HS256', expiresIn: exp });
    const url = `${config.publicUrl}/storage/v1/object/sign/${b}/${path.split('/').map(encodeURIComponent).join('/')}?token=${token}`;
    return { signedURL: url, signedUrl: url };
  }

  // a signed link being opened: { file, stream(start?, end?) }
  async function open(b, rawPath, token) {
    const path = cleanPath(rawPath);
    let p;
    try { p = jwt.verify(String(token || ''), config.jwtSecret, { algorithms: ['HS256'] }); } catch { throw new ApiError(400, 'This link has expired', 'InvalidJWT'); }
    if (p.b !== b || p.p !== path) throw new ApiError(400, 'Invalid link', 'InvalidJWT');
    const gb = bucket(b), f = (await gb.find({ filename: path }).sort({ uploadDate: -1 }).limit(1).toArray())[0];
    if (!f) throw new ApiError(404, 'Object not found', 'not_found');
    return {
      size: f.length, type: (f.metadata && f.metadata.contentType) || 'application/octet-stream',
      stream: (start, end) => gb.openDownloadStream(f._id, start === undefined ? undefined : { start, end }),
    };
  }

  return { upload, sign, open };
}
