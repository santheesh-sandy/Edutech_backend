// /api/payments/* → payment.controller → payment.service (CCAvenue)
import express from 'express';
import { paymentController } from '../controllers/payment.controller.js';

export function paymentRoutes(r, { services, json }) {
  const P = paymentController(services);
  r.post('/api/payments/ccavenue/order', json, P.createOrder); // course orders need sign-in (checked in the service)
  r.post('/api/payments/ccavenue/response', express.urlencoded({ extended: false, limit: '50kb' }), P.response);
  r.get('/api/payments/ccavenue/pay/:orderId', P.payPage);    // website program registration → CCAvenue
  r.get('/api/payments/ccavenue/status/:orderId', P.status);
  r.get('/api/payments/ccavenue/banks', P.banks);             // net banking: banks available now and not available (CCAvenue)   // the payment result page checks the order here
  r.post('/api/payments/errors', express.json({ limit: '20kb' }), P.reportError); // a payment problem the browser met → paymentErrors
}
