import { createHash } from 'node:crypto';

export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
export const now = () => new Date();
export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const okEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 320;
export const pwOk = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 72 && /[A-Za-z]/.test(p) && /\d/.test(p);
// +91 98765 43210, 098765… → 9876543210; '' when it is not an Indian mobile number
export const indianMobile = (p) => { const d = String(p || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); return /^[6-9]\d{9}$/.test(d) ? d : ''; };
// the date in India, yyyy-mm-dd
export const iso = (d) => (d ? new Date(d).toISOString() : null);
