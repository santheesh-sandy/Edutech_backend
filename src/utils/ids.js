// MongoDB ObjectId helpers. The browser always sees ids as 24-character hex strings.
import mongoose from 'mongoose';

export const { ObjectId } = mongoose.Types;
export const isObjectIdText = (v) => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
// a value from the browser / a token → ObjectId (null when it is not a valid id)
export function toObjectId(v) {
  if (v instanceof ObjectId) return v;
  return isObjectIdText(v) ? new ObjectId(v) : null;
}
export const newId = () => new ObjectId();
export const idText = (v) => (v == null ? null : String(v));
