// GET /health → health.controller
import { healthController } from '../controllers/health.controller.js';

export function healthRoutes(r) {
  const H = healthController();
  r.get('/health', H.health);
}
