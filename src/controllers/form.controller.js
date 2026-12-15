// POST /api/forms: website forms (public)
import { asyncHandler as h } from '../utils/api-error.js';

export function formController({ forms, colleges }) {
  return {
    submit: h(async (req, res) => res.status(201).json(await forms.submit(req.ctx, req.body || {}, req.ip))),
    collegeOptions: (req, res) => res.json(colleges.options()),
    collegeRegister: h(async (req, res) => res.status(201).json(await colleges.register(req.body, { ip: req.ip, pageUrl: req.get('referer') }))),
  };
}
