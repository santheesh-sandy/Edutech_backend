// /api/payments/*: CCAvenue online payments
import { asyncHandler as h } from '../utils/api-error.js';

export function paymentController({ payments }) {
  return {
    createOrder: h(async (req, res) => res.json(await payments.createOrder(req.ctx, req.body || {}))),
    // CCAvenue posts { encResp, orderNo } here, then the learner is sent back to the site
    // In the portal's payment popup (an iframe), the result page opens in the whole window instead of inside the popup.
    response: h(async (req, res) => {
      const url = await payments.handleResponse(req.body || {});
      if (req.get('sec-fetch-dest') !== 'iframe') return res.redirect(303, url);
      const js = JSON.stringify(url).replace(/</g, '\\u003c');
      res.set({ 'Cache-Control': 'no-store', 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'self'" }).type('html')
        .send('<!doctype html><meta charset="utf-8"><title>Payment</title><p style="font:15px system-ui;text-align:center;margin-top:40px">Opening your payment result…</p><script>var u=' + js + ';try{window.top.location.replace(u)}catch(e){location.replace(u)}</script>');
    }),
    reportError: h(async (req, res) => res.status(201).json(await payments.reportError(req.ctx, req.body || {}, req.ip, req.get('user-agent')))),
    banks: h(async (req, res) => res.set('Cache-Control', 'public, max-age=120').json(await payments.banks())),
    status: h(async (req, res) => res.set('Cache-Control', 'no-store').json(await payments.orderStatus(req.params.orderId))),
    payPage: h(async (req, res) => res.set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action https://*.ccavenue.com" }).type('html').send(await payments.payPage(req.params.orderId))),
  };
}
