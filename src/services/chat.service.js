// AI chatbot: the shared chat code (chat-engine.service.js) with a MongoDB rate limit and the learner's own details.
import { createChatHandler } from './chat-engine.service.js';
import { LearnerProfile } from '../models/index.js';
import { enrollmentDocsOf } from '../models/learner-enrollments.js';
import { toObjectId } from '../utils/ids.js';

export function createChatService({ config, auth }) {
  const handle = createChatHandler({
    env: (k) => config.env[k],
    rateLimit: (key, perMin) => auth.limit('chat:' + key, perMin, 60),
    verifyUser: async (token) => {
      const ctx = auth.context({ headers: { authorization: 'Bearer ' + token } });
      if (!ctx.uid) return null;
      const userId = toObjectId(ctx.uid);
      const [p, s] = await Promise.all([
        LearnerProfile.findOne({ userId }, { currentSituation: 1, careerGoal: 1, hoursPerWeek: 1, education: 1 }).lean(),
        enrollmentDocsOf(userId),
      ]);
      const list = s;
      const enrolled = list.map((e) => e.courseTitle || 'course ' + e.courseNumber).slice(0, 10);
      // the chat code reads the website's names
      const profile = p ? { situation: p.currentSituation, goal: p.careerGoal, hours_per_week: p.hoursPerWeek, education: p.education } : null;
      return { id: ctx.uid, enrolled, profile };
    },
  });
  return { handle };
}
