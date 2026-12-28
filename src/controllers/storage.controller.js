// /storage/v1/*: uploaded files (résumés, staff course uploads, payment receipts)
import { asyncHandler as h, ApiError } from '../utils/api-error.js';

export function storageController({ storage }) {
  return {
    upload: h(async (req, res, next) => {
      if (req.params.bucket === 'sign') return next();
      const type = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      res.json(await storage.upload(req.ctx, req.params.bucket, req.params[0], {
        type, body: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), upsert: String(req.headers['x-upsert']) === 'true', ip: req.ip,
      }));
    }),
    sign: h(async (req, res) => res.json(await storage.sign(req.ctx, req.params.bucket, req.params[0], req.body && req.body.expiresIn))),
    // open a signed link (supports Range, so videos can seek)
    download: h(async (req, res, next) => {
      const f = await storage.open(req.params.bucket, req.params[0], req.query.token);
      // a stored file is never run as a page on this site (sandbox), only shown or downloaded
      res.set({ 'Content-Type': f.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=600', 'Content-Security-Policy': "sandbox; default-src 'none'; media-src 'self'; img-src 'self'", 'X-Content-Type-Options': 'nosniff' });
      // a PDF (its content was checked at upload) opens in the lesson page's own viewer, which a sandbox or DENY would block
      if (f.type === 'application/pdf') res.set({ 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'" });
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
      if (m && f.size) {
        const start = m[1] === '' ? Math.max(0, f.size - +m[2]) : +m[1];
        const end = m[1] !== '' && m[2] !== '' ? Math.min(+m[2], f.size - 1) : f.size - 1;
        if (start > end || start >= f.size) return res.status(416).set('Content-Range', `bytes */${f.size}`).end();
        res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${f.size}`, 'Content-Length': String(end - start + 1) });
        return f.stream(start, end + 1).on('error', next).pipe(res);
      }
      if (!f.size && m) throw new ApiError(416, 'Empty file');
      res.set('Content-Length', String(f.size));
      f.stream().on('error', next).pipe(res);
    }),
  };
}
