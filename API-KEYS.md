# API keys and settings the backend needs

Put them in `backend/.env` (copy `.env.example`) or in your host's environment settings. **Never commit `.env`, and never
put any of these in the website or portal code**: the browser only ever talks to this backend.

## Required to go live

| Setting | What it is | Where to get it |
|---|---|---|
| `MONGODB_URI` | Database connection string | MongoDB Atlas → your cluster → **Connect → Drivers** → copy `mongodb+srv://user:password@cluster…/`. Under **Network Access** allow your server's IP. |
| `MONGODB_DB` | Database name | Any name, e.g. `ingage` |
| `JWT_SECRET` | Signs sign-in tokens, file links and video links | Make one: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`. Changing it logs everyone out. |
| `PUBLIC_API_URL` | This backend's public address, e.g. `https://api.ingageedutech.com` | Your host / domain (HTTPS). Used in email links, video links and the CCAvenue return address. |
| `ALLOWED_ORIGINS` | The sites allowed to call the API, comma separated | e.g. `https://www.ingageedutech.com,https://ingageedutech.com` |
| `SITE_URL` | The website learners return to after paying | e.g. `https://www.ingageedutech.com` |
| `CCAVENUE_MERCHANT_ID` | CCAvenue merchant ID | CCAvenue dashboard → **Settings → API Keys** |
| `CCAVENUE_ACCESS_CODE` | CCAvenue access code (sent with each payment) | Same page. Access code and working key are tied to your website domain. |
| `CCAVENUE_WORKING_KEY` | CCAvenue working key (encrypts each payment; **secret**) | Same page |
| `CCAVENUE_ENV` | `test` (test.ccavenue.com) or `live` (secure.ccavenue.com) | Start with `test`; switch to `live` when CCAvenue activates your account |
| `CCAVENUE_ENCRYPTION` | `aes-128` (default) or `aes-256`: the version of CCAvenue's integration kit the account uses. Each has its own CCAvenue address | Ask CCAvenue which one is active for your merchant ID |
| `CCAVENUE_RECHECK` | `on` (default) or `off`: unfinished payments are looked up at CCAvenue every 10 minutes, and a paid one opens its course | Ask CCAvenue to switch on the Order Status API and register the server's public IP address |
| `AWS_ACCESS_KEY_ID` | Amazon S3 access key (course videos and slides) | AWS → **IAM → Users → Create user** (no console access) → attach the policy below → **Security credentials → Create access key** |
| `AWS_SECRET_ACCESS_KEY` | Its secret (**secret**) | Shown once when the access key is created |
| `AWS_REGION` | The bucket's region | `ap-south-1` (Mumbai) for `ingage-lms` |
| `AWS_S3_BUCKET` | The bucket with the course files | `ingage-lms` |

For local tests, open the website at http://localhost:5173 with the backend listening on port 8787. The Vite proxy forwards the payment post to the API. The redirect and cancel URL is http://localhost:5173/api/payments/ccavenue/response.

For hosted checkout, the payment origin defaults to PUBLIC_API_URL. If the approved website proxies the payment routes, set CCAVENUE_PUBLIC_URL to its HTTPS origin without a path. Register the checkout origin and the payment origin's /api/payments/ccavenue/response URL with CCAvenue. Changing a callback cannot authorize a different checkout website.

For error 10002, verify the merchant ID, access code and working key are from the same merchant and environment. Confirm that CCAvenue has enabled the checkout website for the test account. If localhost is unavailable, use an approved HTTPS test site. Restart the API after changing settings and start a fresh checkout.

IAM policy for the S3 user (read only, one bucket):

```json
{
  "Version": "2012-10-17",
  "Statement": [{ "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::ingage-lms/*" }]
}
```

With the AWS keys set, turn on **Block all public access** for the bucket: learners then open each video or slide through
a signed link that works for `S3_SIGNED_URL_SECONDS` (default 1 hour), and only when they are enrolled. The slide viewer
(Office Online) opens slides through the same signed links. Without the keys the backend sends the plain S3 address and
the bucket has to stay publicly readable.

## Testing with Postman

Postman needs **no secret keys**: the secrets above stay on the server. Import `postman/InGage-API.postman_collection.json`
and an environment:

| Environment variable | Local (`InGage-Local`) | Live (`InGage-Live`) |
|---|---|---|
| `baseUrl` | `http://localhost:8787` | `https://api.ingageedutech.com` (your `PUBLIC_API_URL`) |
| `siteOrigin` | `http://localhost:5173` | `https://ingageedutech.com` (must be in `ALLOWED_ORIGINS`; used by the chat request) |
| `staffEmail` / `staffPassword` | `admin@ingage.test` / `Admin12345` (made by `npm run dev:memory`) | a real staff account (`npm run make-admin`) |
| `learnerPassword` | `Passw0rd1` | same (a new test learner is signed up on every run) |
| `courseId`, `videoCourseId` | `2` | a paid course / a course with S3 videos |
| tokens, ids | filled in by the requests | same |

Signed-in requests send `Authorization: Bearer {{learnerToken}}` or `{{staffToken}}`. On the live server the run creates
a test learner, a few form submissions and unpaid CCAvenue orders: delete them afterwards (Admin, or in MongoDB: `websiteFormSubmissions`, `ccavenuePayments`).

## Recommended

| Setting | What it is | Where to get it |
|---|---|---|
| `SMTP_URL` | Sends account emails (invites, sign-in links, password reset) | Any SMTP service. Gmail: turn on 2-step verification → **App passwords** → `smtps://you%40gmail.com:app-password@smtp.gmail.com:465`. Or Amazon SES / Brevo / Zoho SMTP. Without it emails are only printed in the server log. |
| `MAIL_FROM` | Sender shown on those emails | e.g. `InGage EduTech <noreply@ingageedutech.com>` (must be allowed by your SMTP service) |
| `AI_API_KEY` | AI chatbot key | Gemini (default): **Google AI Studio → Get API key**. Any OpenAI-compatible API also works with `AI_BASE_URL` + `AI_MODEL`. (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` work too.) |
| `GOOGLE_CLIENT_ID` | "Continue with Google" | Google Cloud Console → **APIs & Services → Credentials → Create OAuth client ID → Web application**; add your site addresses under *Authorised JavaScript origins*. Only the client ID is needed (no secret). |

## Optional (defaults are fine)

| Setting | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | Port the server listens on |
| `AI_MODEL` / `AI_BASE_URL` | Gemini 2.5 Flash | Chat model and OpenAI-compatible endpoint |
| `RATE_LIMIT` | `15` | Chat messages per minute per visitor |
| `REQUIRE_EMAIL_CONFIRM` | `false` | `true` = new accounts confirm their email before logging in (needs `SMTP_URL`) |
| `ACCESS_TOKEN_TTL` | `3600` | Seconds a sign-in token lasts (the site renews it) |
| `REFRESH_TOKEN_DAYS` | `30` | Days a learner stays logged in |
| `PAYMENT_COUPONS` | `INGAGE10:10,WELCOME5:5` | Course checkout discount codes (keep in step with `COUPONS` in the portal) |
| `PAYMENT_MIN_FEE` | `499` | Lowest course fee after a discount (the portal's `MINP`) |
| `S3_SIGNED_URL_SECONDS` | `3600` | How long a signed S3 link works |
| `MEDIA_LINK_HOURS` | `6` | How long a learner's video links last (the page fetches new ones every 5 minutes) |
| `SITE_NAME` | `InGage EduTech` | Name in emails |
| `FORM_NOTIFY_EMAIL` | – | Who gets an email for every website form (comma separated). Not set: `noreply@ingageedutech.com`; `none`: no emails. Needs `SMTP_URL` |
| `DAILY_REPORT_EMAIL` | – | Who gets the daily report at 9 PM India time: enrolments, payments and student details (comma separated). Not set: `noreply@ingageedutech.com` and `sriharsha@myingage.com`; `none`: no report. Needs `SMTP_URL`. See it without sending: `npm run daily-report` |
| `JOB_FEED_URL` · `JOB_SHEET_ID` | the InGage internship website | Where the internships and jobs matched to the courses come from, read every Friday. `none`: off |
| `PROGRAM_FEE` | `2499` | Fee of a Google program registration when the program is not in the database; the others are charged their own fee (Admin → Courses) |
| `FORM_RATE_LIMIT` | `30` | Website form submissions per 10 minutes from one internet address |
| `DNS_SERVERS` | `1.1.1.1,8.8.8.8` | Only if MongoDB Atlas fails with "querySrv ECONNREFUSED": DNS servers for the `mongodb+srv` lookup (used automatically) |
| `MOCK_AI` | – | `1` = canned chat replies without an AI key (testing only) |

## Not needed any more

The only database is MongoDB (settings above) and the only payment gateway is CCAvenue; no other database or
gateway keys are needed.

## Website / portal build settings (not secret)

| Setting | Where | Meaning |
|---|---|---|
| `INGAGE_API_URL` | when building the portal: `INGAGE_API_URL=https://api.ingageedutech.com node scripts/build.mjs` | The backend address the portal calls. Without it the portal runs in demo mode. |
| `VITE_API_URL` | website `.env` (`npm run package:qa` / `package:prod` set it to the site address for you) | The backend address. Website forms are saved there, and the deploy builds the learning portal against it |
| `VITE_PROGRAM_PAYMENT_URL` | website `.env` | Optional payment link for the ₹499 Google program pages |
