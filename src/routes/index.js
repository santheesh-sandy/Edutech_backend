// Every API route, one file per feature: path → middleware → controller → service → model.
// The full name mapping is in backend/STRUCTURE.md; request/response examples are in backend/API.md.
import express from 'express';
import { healthRoutes } from './health.routes.js';
import { authRoutes } from './auth.routes.js';
import { dataRoutes } from './data.routes.js';
import { storageRoutes } from './storage.routes.js';
import { courseRoutes } from './course.routes.js';
import { paymentRoutes } from './payment.routes.js';
import { formRoutes } from './form.routes.js';
import { chatRoutes } from './chat.routes.js';
import { websiteRoutes } from './website.routes.js';
import { adminRoutes } from './admin.routes.js';
import { ambassadorRoutes } from './ambassador.routes.js';
import { liveJobsRoutes } from './live-jobs.routes.js';
import { skillPlansRoutes } from './skill-plans.routes.js';

export function buildRoutes({ services, config }) {
  const r = express.Router();
  const ctx = { services, config, json: express.json({ limit: '10mb' }) };
  for (const add of [healthRoutes, authRoutes, dataRoutes, storageRoutes, courseRoutes, paymentRoutes, formRoutes, chatRoutes, websiteRoutes, liveJobsRoutes, adminRoutes, skillPlansRoutes, ambassadorRoutes]) add(r, ctx);
  return r;
}
