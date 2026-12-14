// GST invoice numbers: one unbroken series per financial year (April–March, India time), given out by the server
// only, so two learners never get the same number:  ING/2026-27/1001, ING/2026-27/1002 …
import { nextNumber } from '../models/index.js';

export function financialYear(d = new Date()) {
  const ist = new Date(d.getTime() + 5.5 * 3600e3), y = ist.getUTCFullYear(), start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export async function nextInvoiceNumber(d = new Date()) {
  const fy = financialYear(d);
  return `ING/${fy}/${1000 + (await nextNumber('invoice-' + fy))}`;
}
