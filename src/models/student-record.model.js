// StudentRecord → collection "studentRecords": one document per student (one email = one record), also for a student who
// has not made a sign-in account yet. Written by the server when a course is paid on the Fee Payment form
// (services/registration-access.js) and by staff in Admin → Learners (add, edit, import).
import mongoose from 'mongoose';
import { opts, model, ObjectId } from './model-base.js';
import { Counter } from './counter.model.js';

export const STUDENT_STATUSES = ['active', 'inactive'];

const studentRecordSchema = new mongoose.Schema({
  studentCode: { type: String, required: true, unique: true },       // ING-000001, given by the server
  fullName: String,
  email: String,                                                     // lower case
  phone: String,
  college: String,
  city: String,
  origin: String,                                                    // Fee payment | Added by admin | Self sign-up …
  courses: [String],                                                 // course titles this student may open
  coursePayments: [{ _id: false, courseTitle: String, amount: Number, orderNumber: String, paidAt: Date }], // → ccavenuePayments.orderNumber
  batchName: String,
  status: { type: String, enum: STUDENT_STATUSES, default: 'active' },
  loginMethod: String,                                               // "password" once the student saved one
  passwordSetAt: Date,
  notes: String,
  updatedBy: ObjectId,                                               // the staff account that saved it last
  createdAt: Date,
  updatedAt: Date,
}, opts('studentRecords'));
studentRecordSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
studentRecordSchema.index({ createdAt: -1 });

export const StudentRecord = model('StudentRecord', studentRecordSchema);

// the next free code; a code typed or imported by staff moves the series on (useStudentCode)
export async function nextStudentCode() {
  const r = await Counter.findOneAndUpdate({ name: 'studentCode' }, { $inc: { value: 1 } }, { upsert: true, returnDocument: 'after', lean: true });
  return 'ING-' + String(r.value).padStart(6, '0');
}
export async function useStudentCode(code) {
  const m = /^ING-0*(\d{1,9})$/i.exec(String(code || ''));
  if (m) await Counter.updateOne({ name: 'studentCode' }, { $max: { value: +m[1] } }, { upsert: true });
}
