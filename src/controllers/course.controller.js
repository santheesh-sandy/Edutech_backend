// /api/courses (the header's course menu) and /api/media/<token>/<file> (lesson videos and slides on Amazon S3)
import { asyncHandler as h } from '../utils/api-error.js';

export function courseController({ courses }) {
  return {
    list: h(async (req, res) => res.set('Cache-Control', 'public, max-age=60').json({ data: await courses.list() })),
    // a course picture: the link carries the picture's hash (?v=), so browsers may keep it for a year
    image: h(async (req, res) => {
      const { type, body, etag } = await courses.image(req.params.id);
      res.set({ 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag, 'Cross-Origin-Resource-Policy': 'cross-origin' });
      if (req.get('if-none-match') === etag) return res.status(304).end();
      res.send(body);
    }),
    // checks the media token, then sends the browser to the file on S3 (signed S3 link when AWS keys are set)
    media: h(async (req, res) => {
      // the file part exactly as written in the link (Express would decode it): /api/media/<token>/<S3 key>
      const raw = req.path.split('/').slice(4).join('/');
      const to = await courses.openMedia(req.params.token, raw);
      res.set('Cache-Control', 'private, no-store').redirect(302, to);
    }),
  };
}
