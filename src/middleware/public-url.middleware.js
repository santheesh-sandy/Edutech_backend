// The address this server puts in links (photos, videos, files, payment return, email links): config.publicUrl.
// When PUBLIC_API_URL is still a local address (http://localhost:8787, e.g. a .env copied from a PC) but the visitor
// came through the real site (Host ingageedutech.com, one of ALLOWED_ORIGINS / SITE_URL), every link would point at
// the visitor's own computer. Here the link address is then the site the request came to, for that request only.
// With a public PUBLIC_API_URL nothing changes.
import { AsyncLocalStorage } from 'node:async_hooks';

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$/i;
const store = new AsyncLocalStorage();
export const isLocalUrl = (u) => LOCAL.test(String(u || '').replace(/\/+$/, ''));

function hostOf(u) { try { return new URL(u).host.toLowerCase(); } catch { return ''; } }

// makes config.publicUrl answer per request; returns the middleware
export function publicUrl(config) {
  let fixed = String(config.publicUrl || '');
  Object.defineProperty(config, 'publicUrl', {
    configurable: true, enumerable: true,
    get() { const s = store.getStore(); return (s && s.base) || fixed; },
    set(v) { fixed = String(v || ''); },
  });
  return (req, res, next) => {
    if (!isLocalUrl(fixed)) return next();
    const host = String(req.get('host') || '').toLowerCase();
    const allowed = [...(config.allowedOrigins || []), config.siteUrl].map(hostOf).filter((h) => h && !isLocalUrl('http://' + h));
    if (!host || !allowed.includes(host)) return next();
    req.linkBase = { from: fixed, to: `${req.protocol === 'https' ? 'https' : 'http'}://${host}` };
    store.run({ base: req.linkBase.to }, next);
  };
}
