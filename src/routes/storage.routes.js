// /storage/v1/* → storage.controller → storage.service (uploaded files in GridFS)
import express from 'express';
import { storageController } from '../controllers/storage.controller.js';

export function storageRoutes(r, { services, json }) {
  const S = storageController(services);
  r.post('/storage/v1/object/:bucket/*', express.raw({ type: () => true, limit: '55mb' }), S.upload);
  r.post('/storage/v1/object/sign/:bucket/*', json, S.sign);
  r.get('/storage/v1/object/sign/:bucket/*', S.download);
}
