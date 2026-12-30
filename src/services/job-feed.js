// Reads the openings list of the InGage internship website (JOB_FEED_URL): its data.js, which it refreshes every Friday
// from Unstop and company job boards, and its Google Sheet (JOB_SHEET_ID), where the team adds openings by hand.
//   readFeed({ url, sheetId, fetch })  → [opening …], every opening once, closed ones left out
// data.js is only read as text (JSON after "window.DATA ="); nothing in it is ever run.
import { createHash } from 'node:crypto';

const TABS = { internships: ['Internships', 'organisation'], freshers: ['Fresher Jobs', 'experience'], feed: ['Make Feed', 'apply link'] };
const MAX = 15e6, DAY = 864e5, IST = 5.5 * 36e5, OLD = 45 * DAY;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CITIES = [['Remote', /remote|virtual|work from home/i], ['Bengaluru', /bengaluru|bangalore/i], ['Hyderabad', /hyderabad/i], ['Chennai', /chennai/i], ['Pune', /pune/i],
  ['Mumbai', /mumbai|thane/i], ['Delhi NCR', /delhi|gurugram|gurgaon|noida|faridabad|ghaziabad/i], ['Ahmedabad', /ahmedabad/i], ['Kolkata', /kolkata/i], ['Kochi', /kochi|ernakulam/i],
  ['Jaipur', /jaipur/i], ['Indore', /indore/i], ['Lucknow', /lucknow/i], ['Coimbatore', /coimbatore/i], ['Salem', /\bsalem\b/i], ['Hosur', /hosur/i], ['Trichy', /trichy|tiruchirappalli/i], ['Madurai', /madurai/i]];

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').replace(/\s+/g, ' ').trim()]).filter(([h]) => h)));
}
// "25-Dec-2026" → the start of that day in India
export function parseDate(text) {
  const m = /(\d{1,2})[-\s]([a-z]{3})[a-z]*[-\s](\d{4})/i.exec(text || ''), month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  return month < 0 ? null : new Date(Date.UTC(+m[3], month, +m[1]) - IST);
}
const known = (v) => (/^(|-|not (stated|confirmed|checked|clear).*)$/i.test(v || '') ? '' : v);
function webLink(v) {
  try { const u = new URL(String(v || '').trim()); return /^https?:$/.test(u.protocol) && !u.username && u.href.length <= 1000 ? u.href : ''; } catch { return ''; }
}
// the same job can be linked with other tracking text after the address
const linkKey = (url) => url.toLowerCase().replace(/[?#].*$/, (m) => (/gh_jid|jobid|\/careers/i.test(m) ? m : '')).replace(/\/+$/, '');
// lowest pay a month in rupees; 0 = not clear
export function monthlyPay(pay) {
  const m = /(?:rs|inr|₹)\.? ?([\d,]+)/i.exec(pay || ''), n = m ? Number(m[1].replace(/,/g, '')) : 0;
  return n < 100 ? 0 : /a year|per year|per annum|\blpa\b/i.test(pay) ? Math.round(n / 12) : n;
}
const cut = (s, n) => String(s || '').slice(0, n);

function toOpening(row, base) {
  const title = row.role || row.title, companyName = row.organisation || row.company, applyLink = webLink(row.link || row['apply link']);
  if (!title || !companyName || !applyLink) return null;
  const last = known(row['last date']), closes = parseDate(last), location = known(row.location), payText = known(row.stipend || row['stipend (per month)'] || row.salary);
  return {
    jobKey: createHash('sha256').update(`${companyName}|${title}|${linkKey(applyLink)}`.toLowerCase()).digest('hex').slice(0, 24),
    jobType: /apprentic/i.test(title) ? 'Apprenticeship' : /^(internship|apprenticeship)$/i.test(base) ? base[0].toUpperCase() + base.slice(1).toLowerCase() : 'Fresher job',
    title: cut(title, 160), companyName: cut(companyName, 120), location: cut(location, 160), cities: CITIES.filter((c) => c[1].test(location)).map((c) => c[0]),
    payText: cut(payText, 120), monthlyPay: monthlyPay(payText) || null, experience: cut(known(row.experience), 120), applyLink,
    sourceName: row.source === 'Unstop' ? 'Unstop' : 'Company job page',
    lastDateText: cut(last, 80), closesAt: closes && new Date(+closes + DAY - 1), checkedAt: parseDate(row['last checked'] || row['date checked']),
  };
}
export function openingsOf(data, now = new Date()) {
  const seen = new Set();
  return [
    ...parseCsv(data.internships).map((r) => toOpening(r, 'Internship')),
    ...parseCsv(data.freshers).map((r) => toOpening(r, 'Fresher job')),
    ...parseCsv(data.openings).map((r) => toOpening(r, r.type)),
    ...parseCsv(data.feed).filter((r) => /\b(intern|internship|apprentice|apprenticeship|trainee)\b/i.test(r.title)).map((r) => toOpening(r, 'Internship')),
  ].filter((j) => {
    if (!j || (j.closesAt && j.closesAt < now)) return false;
    if (!j.closesAt && j.checkedAt && now - j.checkedAt > OLD) return false; // no last date and not checked for 45 days
    const k = linkKey(j.applyLink);
    // titles written by hand differ from the feed's: a job's own page counts once whatever the title
    if (seen.has(k + j.title) || (/\d{6}|[0-9a-f]{8}-[0-9a-f]{4}/i.test(k) && seen.has(k))) return false;
    seen.add(k + j.title).add(k);
    return true;
  });
}

async function get(doFetch, url) {
  const r = await doFetch(url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`The openings list answered ${r.status}`);
  const text = await r.text();
  if (text.length > MAX) throw new Error('The openings list is too large');
  return text;
}
export async function readFeed({ url, sheetId, fetch: doFetch = globalThis.fetch, now = new Date() }) {
  const text = await get(doFetch, url);
  const m = /^\s*window\.DATA\s*=\s*([\s\S]*?);?\s*$/.exec(text);
  let data;
  try { data = JSON.parse(m ? m[1] : text); } catch { throw new Error('The openings list could not be read'); }
  if (!data || typeof data !== 'object' || typeof data.openings !== 'string') throw new Error('The openings list has another format');
  // data.js holds a copy of the sheet; the sheet itself is newer. A tab that cannot be read keeps the copy.
  if (sheetId) {
    await Promise.all(Object.entries(TABS).map(async ([key, [name, has]]) => {
      try {
        const csv = await get(doFetch, `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(name)}`);
        if (csv.split('\n')[0].toLowerCase().includes(`"${has}"`)) data[key] = csv;
      } catch { /* the copy in data.js is used */ }
    }));
  }
  return openingsOf(data, now);
}
