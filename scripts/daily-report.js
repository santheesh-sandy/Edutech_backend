// The daily report by hand (it goes out by itself every day at 6 PM, see src/services/daily-report.service.js).
//   npm run daily-report             show it here for the last 24 hours; nothing is sent
//   npm run daily-report -- --send   email it to DAILY_REPORT_EMAIL now (the 6 PM one still comes)
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { createMailer } from '../src/services/mail.service.js';
import { createDailyReportService } from '../src/services/daily-report.service.js';

loadDotEnv();
const config = readConfig();
const { client } = await connect(config.mongoUri, config.dbName);
const reports = createDailyReportService({ config, mailer: createMailer(config) });
const to = new Date(), from = new Date(+to - 864e5);
try {
  if (process.argv.includes('--send')) {
    if (!config.dailyReportTo || !config.smtpUrl) throw new Error('Set SMTP_URL, and DAILY_REPORT_EMAIL must not be "none".');
    console.log('Sent to ' + config.dailyReportTo, await reports.send(from, to));
  } else {
    const r = await reports.build(from, to);
    console.log(`To: ${config.dailyReportTo || '(off)'}\nSubject: ${r.subject}\n\n${r.text}\nNot sent. To send it now: npm run daily-report -- --send`);
  }
} finally { await client.close(); }
process.exit(0);
