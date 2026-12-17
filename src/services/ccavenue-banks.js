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
// CCAvenue's answer → { available, unavailable } net banking banks, sorted by name
export function parseBanks(text) {
  let body = String(text || '').trim();
  const jsonp = /^[\w$.]+\s*\(([\s\S]*)\)\s*;?$/.exec(body);
  if (jsonp) body = jsonp[1];
  let data;
  try { data = JSON.parse(body); } catch { throw new Error('CCAvenue sent an answer that is not JSON.'); }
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
  return { available: available.sort(byName), unavailable: unavailable.sort(byName) };
}

export function createBankList({ config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const cc = config.ccavenue;
  let cache = null;
  return async function banks() {
    if (!cc.accessCode) return { live: false, checkedAt: null, available: [], unavailable: [], error: 'CCAvenue is not set up on the server (CCAVENUE_ACCESS_CODE is missing), so bank status cannot be checked.' };
    if (cache && now() - cache.at < TTL) return cache.value;
    const url = `https://${cc.live ? 'secure' : 'test'}.ccavenue.com/transaction/transaction.do?command=getJsonData&access_code=${encodeURIComponent(cc.accessCode)}&currency=INR&amount=1.00`;
    try {
      const r = await fetchImpl(url, { headers: { Accept: 'application/json, text/javascript, */*' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('CCAvenue answered with error ' + r.status + '.');
      const value = { live: true, checkedAt: new Date(now()).toISOString(), ...parseBanks(await r.text()), error: null };
      cache = { at: now(), value };
      return value;
    } catch (e) {
      // the last good list is better than nothing; say how old it is
      if (cache) return { ...cache.value, stale: true, error: 'Could not refresh from CCAvenue: ' + (e.message || 'no answer') };
      return { live: false, checkedAt: null, available: [], unavailable: [], error: 'Could not reach CCAvenue to check bank status: ' + (e.message || 'no answer') };
    }
  };
}
