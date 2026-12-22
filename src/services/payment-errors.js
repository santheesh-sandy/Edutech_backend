// Saves payment problems in MongoDB (paymentErrors). Never throws: a failed log must not break a payment.
import { PaymentError } from '../models/index.js';
import { toFlat } from '../models/flat-fields.js';
import { toObjectId } from '../utils/ids.js';

const clip = (v, n) => (v == null ? undefined : String(v).slice(0, n));
const num = (v) => (Number.isFinite(+v) && v !== '' && v != null ? +v : undefined);
// a small plain copy (no huge or nested data, no "$" keys)
function plain(v, depth = 0) {
  if (v == null || typeof v !== 'object') return typeof v === 'string' ? v.slice(0, 500) : v;
  if (depth > 2) return undefined;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => plain(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v).slice(0, 30)) if (!/^\$|\./.test(k) && !/key|secret|password|token|card|cvv/i.test(k)) out[k] = plain(x, depth + 1);
  return out;
}

export async function logPaymentError(e) {
  try {
    const now = new Date();
    await PaymentError.collection.insertOne(Object.fromEntries(Object.entries({
      source: clip(e.source, 20) || 'server', stage: clip(e.stage, 60), message: clip(e.message, 1000), status: num(e.status),
      orderNumber: clip(e.orderNumber, 60), courseNumber: num(e.courseNumber), userId: e.userId ? toObjectId(String(e.userId)) || undefined : undefined,
      email: clip(e.email, 320), amount: num(e.amount), ...toFlat('gateway', plain(e.gateway)), ...toFlat('detail', plain(e.details)),
      page: clip(e.page, 300), userAgent: clip(e.userAgent, 300), createdAt: now, expiresAt: new Date(now.getTime() + 365 * 864e5),
    }).filter(([, v]) => v !== undefined)));
  } catch { /* the log is best effort */ }
}
