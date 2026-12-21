// Net banking: which banks CCAvenue can take a payment from right now, and which are down.
// CCAvenue's seamless checkout asks its server for the merchant's payment options:
//   https://{secure|test}.ccavenue.com/transaction/transaction.do?command=getJsonData&access_code=…&currency=INR&amount=…
// The answer lists every option with its type (OPTNBK = net banking), the bank's name and a status: ACTI = taking
// payments, anything else (DOWN, …) = not now, often with a statusMessage. The answer is JSON (sometimes wrapped as
// JSONP, sometimes with the lists as JSON text inside JSON), so it is read loosely. Kept for 5 minutes.
const TTL = 5 * 60e3;

// every object in the answer that describes one payment option (it has a cardName)
function optionsIn(v, out = [], depth = 0) {
  if (depth > 12 || v == null) return out;
  if (typeof v === 'string') {
    const t = v.trim();
    if (/^[[{]/.test(t)) { try { optionsIn(JSON.parse(t), out, depth + 1); } catch { /* plain text */ } }
    return out;
  }
  if (Array.isArray(v)) { for (const x of v) optionsIn(x, out, depth + 1); return out; }
  if (typeof v === 'object') {
    if (v.cardName) out.push(v);
    else for (const x of Object.values(v)) optionsIn(x, out, depth + 1);
  }
  return out;
}
// every "payOpt" named in the answer, at any depth (lists may be JSON text inside JSON)
function payOpts(v, out = [], depth = 0) {
  if (depth > 12 || v == null) return out;
  if (typeof v === 'string') { const t = v.trim(); if (/^[[{]/.test(t)) { try { payOpts(JSON.parse(t), out, depth + 1); } catch { /* plain text */ } } return out; }
  if (Array.isArray(v)) { for (const x of v) payOpts(x, out, depth + 1); return out; }
  if (typeof v === 'object') { if (v.payOpt) out.push(v.payOpt); for (const x of Object.values(v)) payOpts(x, out, depth + 1); }
  return out;
}
// CCAvenue's answer → { options, available, unavailable } net banking banks, sorted by name
export function parseBanks(text) {
  let body = String(text || '').trim();
  const jsonp = /^[\w$.]+\s*\(([\s\S]*)\)\s*;?$/.exec(body);
  if (jsonp) body = jsonp[1];
  let data;
  try { data = JSON.parse(body); } catch { throw new Error('CCAvenue sent an answer that is not JSON.'); }
  // CCAvenue refuses with [{"error":"Invalid Url"}] when the request does not come from the website registered for the
  // access code (it reads the Referer): that is an error, not "no banks"
  const refused = (Array.isArray(data) ? data : [data]).map((x) => x && x.error).filter(Boolean)[0];
  if (refused) throw new Error('CCAvenue refused: ' + refused + ' (the access code works only from the website address registered for it)');
  // the payment types switched on for the merchant: OPTNBK net banking, OPTUPI, OPTCRDC credit card, OPTDBCRD debit card, OPTWLT wallets …
  const options = [...new Set([...payOpts(data), ...optionsIn(data).map((o) => o.payOptType)].filter((x) => /^OPT[A-Z]+$/.test(String(x))))];
  const nb = optionsIn(data).filter((o) => /NBK|NET\s*BANK/i.test(String(o.payOptType || o.cardType || '')));
  const seen = new Set(), available = [], unavailable = [];
  for (const o of nb) {
    const name = String(o.cardName).trim(), key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const status = String(o.status || '').trim().toUpperCase();
    if (status === 'ACTI' || status === 'ACTIVE') available.push({ name });
    else unavailable.push({ name, status: status || 'UNKNOWN', message: String(o.statusMessage || '').trim() || null });
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return { options, available: available.sort(byName), unavailable: unavailable.sort(byName) };
}

// The tab the learner picked (OPTUPI, OPTCRDC, OPTDBCRD, OPTNBK …) if CCAvenue has it switched on for the merchant.
// When it is off (or a card type CCAvenue lists under the other card name), the nearest one that is on; otherwise none,
// so CCAvenue opens on every option it has instead of an error page. An unknown list keeps the pick.
export function pickOption(opt, options) {
  if (!opt || !Array.isArray(options) || !options.length) return opt;
  if (options.includes(opt)) return opt;
  const card = { OPTDBCRD: 'OPTCRDC', OPTCRDC: 'OPTDBCRD' }[opt];
  return card && options.includes(card) ? card : undefined;
}

export function createBankList({ config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const cc = config.ccavenue;
  let cache = null;
  return async function banks() {
    if (!cc.accessCode) return { live: false, checkedAt: null, available: [], unavailable: [], error: 'CCAvenue is not set up on the server (CCAVENUE_ACCESS_CODE is missing), so bank status cannot be checked.' };
    if (cache && now() - cache.at < TTL) return cache.value;
    const url = `https://${cc.live ? 'secure' : 'test'}.ccavenue.com/transaction/transaction.do?command=getJsonData&access_code=${encodeURIComponent(cc.accessCode)}&currency=INR&amount=1.00`;
    try {
      // the website address registered with CCAvenue (SITE_URL), as a browser on the site would send it
      const site = String(config.siteUrl || config.publicUrl || '').replace(/\/+$/, '');
      const r = await fetchImpl(url, { headers: { Accept: 'application/json, text/javascript, */*', ...(site ? { Referer: site + '/', Origin: site } : {}) }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('CCAvenue answered with error ' + r.status + '.');
      const value = { live: true, checkedAt: new Date(now()).toISOString(), ...parseBanks(await r.text()), error: null };
      cache = { at: now(), value };
      return value;
    } catch (e) {
      // the last good list is better than nothing; say how old it is
      if (cache) return { ...cache.value, stale: true, error: 'Could not refresh from CCAvenue: ' + (e.message || 'no answer') };
      return { live: false, checkedAt: null, options: [], available: [], unavailable: [], error: 'Could not check with CCAvenue: ' + (e.message || 'no answer') };
    }
  };
}
