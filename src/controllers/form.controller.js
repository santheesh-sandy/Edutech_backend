// POST /api/forms: website forms (public)
import { asyncHandler as h } from '../utils/api-error.js';

export function formController({ forms }) {
  return {
    submit: h(async (req, res) => res.status(201).json(await forms.submit(req.ctx, req.body || {}, req.ip))),
  };
}
