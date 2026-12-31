// Start the backend:  npm start   (settings in backend/.env; see .env.example and API-KEYS.md)
import { loadDotEnv, readConfig } from './config/env.js';
import { connect } from './config/database.js';
import { createApp } from './app.js';

loadDotEnv();
const config = readConfig();
await connect(config.mongoUri, config.dbName);
const { app, services } = createApp({ config });
// every day at 9 PM (India time): the day's enrolments and payments, by email to the admin
services.dailyReport.start();
// every Friday: internships and jobs that match the courses, from the openings list to MongoDB (liveJobs)
services.liveJobs.start();
// every 10 minutes: payments whose answer never came back are looked up at CCAvenue
services.paymentRecheck.start();
const server = app.listen(config.port, config.host, () => {
  console.log(`InGage backend → ${config.publicUrl}  (MongoDB database "${config.dbName}")`);
  if (/localhost|127\.0\.0\.1/.test(config.publicUrl) && process.env.NODE_ENV === 'production') {
    console.warn('WARNING: PUBLIC_API_URL is a local address. Set PUBLIC_API_URL=https://<your site> in .env (links use the site address meanwhile).');
  }
  console.log(`Allowed sites: ${config.allowedOrigins.join(', ') || '(none)'}`);
  if (!config.smtpUrl) console.log('SMTP_URL is not set: account emails are printed here instead of being sent.');
  services.mailer.check().then((why) => { if (why) console.error(`WARNING: the mail server refused SMTP_URL (${why}): password-reset and other emails are NOT sent. With Gmail (EAUTH 535), create a new app password and put it in .env.`); });
  if (!config.googleClientId) console.log('GOOGLE_CLIENT_ID is not set: "Continue with Google" is switched off.');
  if (!services.s3.configured) console.log('AWS keys are not set: course files open from their public S3 address.');
  if (!services.payments.ready()) console.log('CCAvenue keys are not set: online payment is off.');
});
// a course video sent through this server (Admin upload, up to 4 GB) can take long: no 5-minute cut-off for a request
server.requestTimeout = 0;
