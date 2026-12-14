// CORS and basic security headers: only the site's own addresses (ALLOWED_ORIGINS) may call the API from a browser.
export const cors = (config) => (req, res, next) => {
  const o = req.headers.origin;
  if (o && config.allowedOrigins.includes(o.replace(/\/+$/, ''))) {
    res.set({ 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-upsert, range',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Max-Age': '600' });
  }
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' });
  // over HTTPS: browsers keep using HTTPS for a year; API answers are never cached by shared caches
  if (String(config.publicUrl || '').startsWith('https://')) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (!res.get('Cache-Control')) res.set('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
};
