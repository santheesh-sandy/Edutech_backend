// Payments, enrolments and payment errors are kept as one flat line per record in MongoDB (billingName, billingCity …),
// so every value has its own column in Atlas and in an export. The website still sends and gets { billing: { name, city … } }:
//   toFlat('billing', { name, pinCode })  → { billingName, billingPinCode }
//   fromFlat('billing', record)           → { name, pinCode }   (a record saved before, with a nested "billing", is read too)
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && v._bsontype === undefined;
const cap = (k) => k.charAt(0).toUpperCase() + k.slice(1);

export function toFlat(prefix, value) {
  const out = {};
  if (!isObj(value)) return out;
  for (const [k, v] of Object.entries(value)) {
    if (!/^\w+$/.test(k) || v === undefined) continue;
    if (isObj(v)) Object.assign(out, toFlat(prefix + cap(k), v));
    else out[prefix + cap(k)] = Array.isArray(v) && v.some((x) => isObj(x) || Array.isArray(x)) ? JSON.stringify(v) : v;
  }
  return out;
}

const mine = (prefix, k) => k.startsWith(prefix) && /^[A-Z0-9_]/.test(k.slice(prefix.length));
export function fromFlat(prefix, doc, nested = prefix) {
  const out = isObj(doc && doc[nested]) ? { ...doc[nested] } : {};
  for (const [k, v] of Object.entries(doc || {})) if (mine(prefix, k)) out[k.charAt(prefix.length).toLowerCase() + k.slice(prefix.length + 1)] = v;
  return out;
}
export const withoutFlat = (prefix, doc) => Object.fromEntries(Object.entries(doc).filter(([k]) => k !== prefix && !mine(prefix, k)));
export const isNested = isObj;
