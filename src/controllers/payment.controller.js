// /api/payments/*: CCAvenue online payments
import { asyncHandler as h } from '../utils/api-error.js';

export function paymentController({ payments }) {
  return {
    createOrder: h(async (req, res) => res.json(await payments.createOrder(req.ctx, req.body || {}))),
    // CCAvenue posts { encResp, orderNo } here, then the learner is sent back to the site
    response: h(async (req, res) => res.redirect(303, await payments.handleResponse(req.body || {}))),
    reportError: h(async (req, res) => res.status(201).json(await payments.reportError(req.ctx, req.body || {}, req.ip, req.get('user-agent')))),
    status: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await payments.orderStatus(req.params.orderId))),
    payPage: h(async (req, res) => res.set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action https://*.ccavenue.com" }).type('html').send(await payments.payPage(req.params.orderId))),
  };
}
