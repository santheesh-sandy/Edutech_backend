// POST /api/forms → form.controller → form.service (Contact, Apply, Careers, Internships, enquiries, program registrations)
import express from 'express';
import { formController } from '../controllers/form.controller.js';

export function formRoutes(r, { services }) {
  const F = formController(services);
  r.post('/api/forms', express.json({ limit: '15mb' }), F.submit);  // public; a CV may come as base64 in "attachment"
}
