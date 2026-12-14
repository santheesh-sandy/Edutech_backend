// Settings every model shares.
//   - _id is a real MongoDB ObjectId on every document; links to other documents are ObjectIds named after what they
//     point to (userId, decidedBy …). Numbers people see (courseNumber, questionNumber, orderNumber) have their own field.
//   - Names are camelCase full words; collections are camelCase plurals (see backend/STRUCTURE.md).
//   - "strict: false" keeps extra fields the site stores (course content, learner dashboard data) without losing them.
import mongoose from 'mongoose';

export const opts = (collection) => ({ collection, versionKey: false, strict: false, autoIndex: false, minimize: false });
export const { Mixed, ObjectId } = mongoose.Schema.Types;
export const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
