// Settings, read from environment variables (or backend/.env; see .env.example and API-KEYS.md).
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export function loadDotEnv(file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || m[1] in process.env) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const list = (v) => String(v || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);

export function readConfig(env = process.env) {
  const c = {
    port: +(env.PORT || 8787),
    mongoUri: env.MONGODB_URI || 'mongodb://127.0.0.1:27017',
    dbName: env.MONGODB_DB || 'ingageEdutech',
    jwtSecret: env.JWT_SECRET || '',
    // this server's address as browsers reach it (email links, file links, video links, payment return)
    publicUrl: String(env.PUBLIC_API_URL || `http://localhost:${env.PORT || 8787}`).replace(/\/+$/, ''),
    // sites allowed to call the API and to be sent back to from email links
    allowedOrigins: list(env.ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:4173'),
    siteUrl: String(env.SITE_URL || '').replace(/\/+$/, ''),
    // production listens only on this machine: the internet reaches the API through nginx (HTTPS), never port 8787
    host: env.HOST || (env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0'),
    accessTtl: +(env.ACCESS_TOKEN_TTL || 3600),
    refreshTtlDays: +(env.REFRESH_TOKEN_DAYS || 30),
    requireEmailConfirm: env.REQUIRE_EMAIL_CONFIRM === 'true',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    smtpUrl: env.SMTP_URL || '',
    mailFrom: env.MAIL_FROM || 'InGage EduTech <noreply@ingageedutech.com>',
    siteName: env.SITE_NAME || 'InGage EduTech',
    aws: {
      region: env.AWS_REGION || 'ap-south-1',
      bucket: env.AWS_S3_BUCKET || 'ingage-lms',
      accessKeyId: env.AWS_ACCESS_KEY_ID || '',
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY || '',
      signedUrlSeconds: +(env.S3_SIGNED_URL_SECONDS || 3600),
      // course photos: <folder>/<course title or number>.jpg (Admin uploads go to <folder>/<course number>.jpg)
      coverFolder: String(env.S3_COURSE_IMAGE_FOLDER || 'course-image').trim().replace(/^\/+|\/+$/g, '') || 'course-image',
      // largest file Admin can upload to S3 (one upload: at most 5 GB)
      maxUploadMB: Math.min(5120, +(env.MEDIA_UPLOAD_MAX_MB || 4096)),
    },
    // course checkout discount codes (same as the portal's): CODE:percent,…  and the lowest fee after a discount
    coupons: Object.fromEntries(String(env.PAYMENT_COUPONS ?? 'INGAGE10:10,WELCOME5:5').split(',').map((s) => s.trim().split(':')).filter((p) => p[0] && +p[1] > 0 && +p[1] < 100).map((p) => [p[0].toUpperCase(), +p[1]])),
    minFee: +(env.PAYMENT_MIN_FEE || 499),
    mediaLinkHours: +(env.MEDIA_LINK_HOURS || 6),
    // website forms: who gets an email for each new submission (comma-separated; not set = the company inbox,
    // noreply@ingageedutech.com; "none" = no emails), program registration fee
    formNotifyTo: /^none$/i.test(String(env.FORM_NOTIFY_EMAIL || '').trim()) ? '' : String(env.FORM_NOTIFY_EMAIL || '').trim() || 'noreply@ingageedutech.com',
    // who gets the daily report at 9 PM (comma-separated; "none" = no report)
    dailyReportTo: /^none$/i.test(String(env.DAILY_REPORT_EMAIL || '').trim()) ? '' : String(env.DAILY_REPORT_EMAIL || '').trim() || 'noreply@ingageedutech.com, sriharsha@myingage.com',
    // internships and jobs shown to learners, collected every Friday: the openings list of the InGage internship website and its
    // Google Sheet (JOB_FEED_URL=none: off; JOB_SHEET_ID=none: only the list)
    jobFeedUrl: /^none$/i.test(String(env.JOB_FEED_URL || '').trim()) ? '' : String(env.JOB_FEED_URL || '').trim() || 'https://ingageintenship.vercel.app/data.js',
    jobSheetId: /^none$/i.test(String(env.JOB_SHEET_ID || '').trim()) ? '' : String(env.JOB_SHEET_ID || '').trim() || '1zyoLl4LD04ItGSYkZo5orrUD9txcIcffRbvA4ya0EX4',
    programFee: +(env.PROGRAM_FEE || 2499),
    formRateLimit: +(env.FORM_RATE_LIMIT || 30),
    ccavenue: {
      merchantId: String(env.CCAVENUE_MERCHANT_ID || '').trim(),
      accessCode: String(env.CCAVENUE_ACCESS_CODE || '').trim(),
      workingKey: String(env.CCAVENUE_WORKING_KEY || '').trim(),
      publicUrl: String(env.CCAVENUE_PUBLIC_URL || '').trim().replace(/\/+$/, ''),
      live: env.CCAVENUE_ENV === 'live',
      // CCAvenue's page in a popup on the portal: only with CCAVENUE_POPUP=on, after CCAvenue has turned iframe checkout on
      // for the merchant account. Default: the learner goes straight to CCAvenue's own payment page (non-seamless, as in
      // CCAvenue's integration kit), which needs nothing more than the website address registered for the access code.
      popup: String(env.CCAVENUE_POPUP || 'off').trim().toLowerCase() === 'on',
      // ask CCAvenue about orders whose answer never came back (payment-recheck.js); needs the server's IP registered there
      recheck: String(env.CCAVENUE_RECHECK || 'on').trim().toLowerCase() !== 'off',
      encryption: String(env.CCAVENUE_ENCRYPTION || 'aes-128').trim().toLowerCase(), // aes-128 | aes-256, see payment.service.js
    },
    env,
  };
  if (!c.siteUrl) c.siteUrl = c.allowedOrigins[0] || '';
  // Vite proxies /api to the backend. Keep local checkout and both return URLs
  // on the website origin, independent of the internal API port.
  if (!c.ccavenue.publicUrl && !c.ccavenue.live && c.siteUrl === 'http://localhost:5173'
      && c.publicUrl === 'http://localhost:8787') c.ccavenue.publicUrl = c.siteUrl;
  if (!['aes-128', 'aes-256'].includes(c.ccavenue.encryption)) throw new Error('CCAVENUE_ENCRYPTION must be aes-128 or aes-256.');
  if (c.ccavenue.publicUrl) {
    const url = new URL(c.ccavenue.publicUrl);
    const localTest = !c.ccavenue.live && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.origin !== c.ccavenue.publicUrl || !(url.protocol === 'https:' || (localTest && url.protocol === 'http:'))) {
      throw new Error('CCAVENUE_PUBLIC_URL must be an HTTPS origin, or a localhost origin in test mode.');
    }
  }
  if (!c.jwtSecret || c.jwtSecret.length < 32) {
    if (env.NODE_ENV === 'production') throw new Error('Set JWT_SECRET (at least 32 random characters).');
    c.jwtSecret = c.jwtSecret || 'dev-only-secret-change-me-dev-only-secret';
  }
  return c;
}
