// What staff decided about a learner is not the learner's to change. When a learner saves their progress (lmsData) the
// server keeps its own copy of:
//   - applicationStatus: Shortlisted, Selected … set in Admin → Applications
//   - practicalTask.status "Reviewed" (Admin → Practical tasks), until the learner hands in something new
// A browser that was open before the change would otherwise save the old status over it. Staff are not limited.
import { LearnerProgress, LearnerJobApplication } from '../models/index.js';
import { toObjectId } from '../utils/ids.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const handedIn = ({ status, ...rest }) => JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]));

export async function guardProgress(ctx, sent) {
  if (!isObj(sent) || await ctx.isStaff()) return sent;
  const userId = toObjectId(ctx.uid), out = { ...sent };
  const [jobs, saved] = await Promise.all([
    LearnerJobApplication.collection.find({ userId, status: { $exists: true } }).toArray(),
    LearnerProgress.collection.findOne({ userId }, { projection: { 'lmsData.practicalTask': 1 } }),
  ]);
  delete out.applicationStatus;
  if (jobs.length) out.applicationStatus = Object.fromEntries(jobs.map((j) => [String(j.jobIndex), j.status]));
  const was = saved && saved.lmsData && saved.lmsData.practicalTask, now = out.practicalTask;
  if (isObj(now)) {
    const reviewed = isObj(was) && was.status === 'Reviewed' && handedIn(was) === handedIn(now);
    if (reviewed) out.practicalTask = { ...now, status: 'Reviewed' };
    else if (now.status === 'Reviewed') out.practicalTask = { ...now, status: 'Submitted' };
  }
  return out;
}
