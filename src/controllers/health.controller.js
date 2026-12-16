import { PACKAGE_PRICING_VERSION } from '../models/index.js';
// /health: the server and the database are up
import mongoose from 'mongoose';
import { asyncHandler as h } from '../utils/api-error.js';

export const healthController = () => ({
  health: h(async (req, res) => { await mongoose.connection.db.command({ ping: 1 }); res.json({ ok: true, pricing: PACKAGE_PRICING_VERSION }); }), // pricing: which package prices this build has (3 = skill credit, pay the effective value)
});
