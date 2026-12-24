// Login cookies: the sign-in tokens live only in HttpOnly cookies, so page scripts (and the Network tab's JSON
// answers) never see them. SameSite=Strict: other sites cannot send them; Secure on https.
export const ACCESS = 'ig_at';   // short-lived login (every API call)
export const AMBASSADOR = 'ig_amb'; // login of a Student / Faculty Ambassador, sent only to AMBASSADOR_PATH
export const AMBASSADOR_PATH = '/api/ambassador';
export const REFERRAL = 'ig_ref';  // the ambassador's code of the link the visitor came with (set by the website, src/utils/referral.js)
export const REFRESH = 'ig_rt';  // renews the login, sent only to /auth/v1

export function readCookie(req, name) {
  const all = String((req.headers && req.headers.cookie) || '');
  for (const part of all.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return ''; } }
  }
  return '';
}

function cookie(req, name, value, maxAge, path) {
  const secure = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${Math.max(0, Math.floor(maxAge))}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

export function setCookie(req, res, name, value, maxAge, path) {
  res.append('Set-Cookie', cookie(req, name, value, maxAge, path));
  res.set('Cache-Control', 'no-store');
}

// sets both cookies and returns what the browser may see: when the login ends, and who is signed in
export function sendSession(req, res, s, config) {
  res.append('Set-Cookie', cookie(req, ACCESS, s.accessToken, s.expiresIn, '/'));
  res.append('Set-Cookie', cookie(req, REFRESH, s.refreshToken, config.refreshTtlDays * 86400, '/auth/v1'));
  res.set('Cache-Control', 'no-store');
  return { expiresIn: s.expiresIn, expiresAt: s.expiresAt, user: s.user };
}

export function clearSession(req, res) {
  res.append('Set-Cookie', cookie(req, ACCESS, '', 0, '/'));
  res.append('Set-Cookie', cookie(req, REFRESH, '', 0, '/auth/v1'));
}
