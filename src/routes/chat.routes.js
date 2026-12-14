// /api/chat → chat.controller → chat.service → chat-engine.service (AI chatbot)
import express from 'express';
import { chatController } from '../controllers/chat.controller.js';

export function chatRoutes(r, { services, config }) {
  const CH = chatController({ ...services, config });
  r.all('/api/chat', express.raw({ type: () => true, limit: '200kb' }), CH.chat);
}
