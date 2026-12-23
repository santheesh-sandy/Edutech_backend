// Account emails (invites, sign-in links, password resets, sign-up confirmation) through SMTP_URL.
// Without SMTP_URL the email is written to the server log instead (local testing only).
import nodemailer from 'nodemailer';

export function createMailer(config, log = console.log) {
  const tx = config.smtpUrl ? nodemailer.createTransport({ url: config.smtpUrl, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000 }) : null;
  const sent = []; // last few messages, for tests
  return {
    sent,
    // at start: does the mail server accept SMTP_URL? null = yes (or no SMTP_URL), else why not
    async check() {
      if (!tx) return null;
      try { await tx.verify(); return null; } catch (e) { return `${e.code || 'error'} ${e.responseCode || ''}`.trim(); }
    },
    async send(msg) {
      if (sent.length) delete sent.at(-1).attachments; // files can be 10 MB: keep those of the last message only
      sent.push({ ...msg }); if (sent.length > 20) sent.shift();
      if (!tx) { log(`[mail: SMTP_URL not set, not sent] to=${msg.to} subject="${msg.subject}"\n${msg.text}\n`); return; }
      await tx.sendMail({ from: config.mailFrom, ...msg });
    },
  };
}
