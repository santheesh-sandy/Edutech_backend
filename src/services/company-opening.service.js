// Openings of client companies, added by staff in Admin → Jobs & internships and shown to learners of their courses.
// live-jobs.service joins them with the openings collected automatically.
import { CompanyOpening, Course, EMPLOYMENT_TYPES } from '../models/index.js';
import { ApiError } from '../utils/api-error.js';
import { toObjectId } from '../utils/ids.js';
import { iso } from '../utils/helpers.js';

// name → [longest text, its name in messages, must it be filled in]
const TEXTS = { clientCompany: [160, 'Client Company', 1], industrySector: [160, 'Industry / Sector'], roleDomain: [160, 'Role / Domain', 1], eligibility: [500, 'Eligibility'], experience: [120, 'Experience'],
  location: [200, 'Location'], salaryStipend: [160, 'Salary / Stipend'], perksBenefits: [1000, 'Perks & Benefits'] };
const bad = (message) => new ApiError(400, message, 'invalid_fields');

async function fields(b) {
  const out = {};
  for (const [k, [max, label, needed]] of Object.entries(TEXTS)) {
    out[k] = typeof b[k] === 'string' || typeof b[k] === 'number' ? String(b[k]).trim() : '';
    if (needed && !out[k]) throw bad(`Please enter ${label}.`);
    if (out[k].length > max) throw bad(`${label} is too long (up to ${max} letters).`);
  }
  if (!EMPLOYMENT_TYPES.includes(b.employmentType)) throw bad('Please choose the Employment Type.');
  const vacancies = Number(b.vacancies);
  if (!Number.isInteger(vacancies) || vacancies < 1 || vacancies > 100000) throw bad('Vacancies must be a whole number from 1.');
  const asked = Array.isArray(b.courseNumbers) ? b.courseNumbers.slice(0, 200).map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  const courseNumbers = asked.length ? await Course.distinct('courseNumber', { courseNumber: { $in: asked }, courseType: { $nin: ['google', 'jobRole'] }, isDeleted: { $ne: true } }) : [];
  if (!courseNumbers.length) throw bad('Please choose at least one course.');
  return { ...out, employmentType: b.employmentType, vacancies, courseNumbers: courseNumbers.sort((x, y) => x - y) };
}
const view = (o) => ({ id: String(o._id), ...Object.fromEntries(Object.keys(TEXTS).map((k) => [k, o[k] || ''])), employmentType: o.employmentType, vacancies: o.vacancies,
  courseNumbers: o.courseNumbers || [], isHidden: !!o.isHidden, createdAt: iso(o.createdAt), updatedAt: iso(o.updatedAt) });
// what learners and visitors see, in the shape of the automatic openings: no salary
const publicView = (o) => ({ id: 'c' + o._id, isAdded: true, jobType: o.employmentType === 'Internship' ? 'Internship' : 'Fresher job', employmentType: o.employmentType, title: o.roleDomain, companyName: o.clientCompany,
  industrySector: o.industrySector || '', location: o.location || '', cities: String(o.location || '').split(/[,/]/).map((x) => x.trim()).filter(Boolean), experience: o.experience || '', eligibility: o.eligibility || '',
  vacancies: o.vacancies, perksBenefits: o.perksBenefits || '', courseNumbers: o.courseNumbers || [] });
const gone = () => new ApiError(404, 'This opening is no longer there', 'not_found');
const NEWEST = { createdAt: -1, _id: -1 };

export function createCompanyOpeningService() {
  const change = async (id, $set) => {
    const _id = toObjectId(id), o = _id && await CompanyOpening.findOneAndUpdate({ _id }, { $set }, { returnDocument: 'after' }).lean();
    return o || null;
  };
  return {
    list: async () => (await CompanyOpening.find({}).sort(NEWEST).lean()).map(view),
    // courseNumbers: null = every course
    visible: async (courseNumbers) => (await CompanyOpening.find({ isHidden: { $ne: true }, ...(courseNumbers && { courseNumbers: { $in: courseNumbers } }) }).sort(NEWEST).limit(1000).lean()).map(publicView),
    add: async (ctx, b) => {
      const now = new Date(), by = toObjectId(ctx.uid);
      return view((await CompanyOpening.create({ ...(await fields(b || {})), isHidden: false, createdBy: by, updatedBy: by, createdAt: now, updatedAt: now })).toObject());
    },
    save: async (ctx, id, b) => {
      const o = await change(id, { ...(await fields(b || {})), updatedBy: toObjectId(ctx.uid), updatedAt: new Date() });
      if (!o) throw gone();
      return view(o);
    },
    // null when the id is not one of these openings
    setHidden: async (ctx, id, isHidden) => {
      const o = await change(id, { isHidden, updatedBy: toObjectId(ctx.uid), updatedAt: new Date() });
      return o && { id: String(o._id), isHidden };
    },
    remove: async (id) => {
      const _id = toObjectId(id);
      if (!_id || !(await CompanyOpening.deleteOne({ _id })).deletedCount) throw gone();
      return { id: String(_id) };
    },
  };
}
