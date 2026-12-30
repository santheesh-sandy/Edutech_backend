// The Express app: security → who is calling → routes → errors.
//   React website / learning portal  ⇄  routes → middleware → controllers → services → Mongoose models  ⇄  MongoDB
import express from 'express';
import { cors } from './middleware/cors.middleware.js';
import { attachUser } from './middleware/auth.middleware.js';
import { publicUrl } from './middleware/public-url.middleware.js';
import { notFound, errorHandler } from './middleware/error.middleware.js';
import { createServices } from './services/index.js';
import { buildRoutes } from './routes/index.js';

export function createApp({ config, mailer, jobFetch, log = console.error }) {
  const linkBase = publicUrl(config); // before the services: they read config.publicUrl for every link
  const services = createServices({ config, mailer, jobFetch });
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(linkBase);
  app.use(cors(config));
  app.use(attachUser(services.auth));
  app.use(buildRoutes({ services, config }));
  app.use(notFound);
  app.use(errorHandler(log));
  return { app, services, auth: services.auth };
}
