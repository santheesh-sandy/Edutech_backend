# InGage EduTech — Backend (ingage-backend)

The API for the InGage website and learning portal: accounts, courses and S3 videos, CCAvenue payments, forms,
files and the chatbot. Node.js + Express + MongoDB (Mongoose). The website is a separate project: **ingage-frontend**.

## Run on your PC
1. `npm install` once.
2. Copy `.env.example` to `.env` and fill in `MONGODB_URI` and the other settings (see MONGODB-SETUP.md, API-KEYS.md).
3. `npm run dev` → http://localhost:8787 (restarts on file changes). Health check: http://localhost:8787/health
4. Start the frontend project (`ingage-frontend`: `npm run dev`) to use the site against it.

## Commands
| Command | What it does |
|---|---|
| `npm run dev` / `npm start` | backend with / without auto-restart |
| `npm run setup:local` | fill the MongoDB on this PC (127.0.0.1:27017): indexes, courses, website content. Ignores the database in `.env` |
| `npm run dev:local` | backend using the MongoDB on this PC |
| `npm run tidy:db` | puts an existing database in order: runs `split:records`, gives old short field names their full names, counts leftovers of deleted accounts and keeps them (`--remove-leftovers` deletes them; payments always stay), fixes indexes, drops empty unused collections and works out broken links again. Shows what it would do; `-- --apply` does it. Safe to run again |
| `npm run split:records` | once: move the old mixed `registrationsAndStudents` collection into `studentRecords`, `collegeRegistrations` and `courseBatches`. Shows what it would do; `-- --apply` copies (the old collection stays as a backup). `npm run setup` does this too |
| `npm run seed:website` | add missing website content to the database in `.env` (`-- --force` overwrites edits) |
| `npm test` | API tests (temporary in-memory MongoDB) |
| `npm run setup` | indexes, courses, website content (and `--admin you@…`) |
| `npm run make-admin -- you@…` | make an account Admin |
| `npm run package:prod` / `package:qa` | `release/ingage-edutech-backend.zip` for AWS (**contains passwords**) |

Deploying: `deploy/README.md`. Structure: STRUCTURE.md. Endpoints: API.md.

---

# InGage EduTech backend (Node.js + Express + MongoDB / Mongoose)

The website and the learning portal call this server for everything: accounts, courses and their S3 videos, progress,
payments (CCAvenue), uploaded files and the AI chat.

- **API.md**: every endpoint, who may call it, request and response.
- **API-KEYS.md**: every key and setting, and where to get it.
- **STRUCTURE.md**: name mapping: API path → route → controller → service → model → MongoDB collection.

## Structure

```
backend/
  src/
    server.js              start: settings → MongoDB → app
    app.js                 security → who is calling → routes → errors
    config/   env.js       settings from .env          database.js   Mongoose connection, indexes, GridFS
    routes/                one file per feature: <feature>.routes.js (path → middleware → controller); index.js joins them
    middleware/            auth.middleware.js (attachUser, requireUser, requireStaff) · cors.middleware.js · error.middleware.js
    controllers/           <feature>.controller.js: auth · data · course · payment · storage · form · chat · health
    services/              business logic, <feature>.service.js
      auth.service.js        accounts, passwords, Google, email links, sessions, rate limits
      course.service.js      courses, who may watch, video links (S3 → /api/media) and the media check
      s3.service.js          Amazon S3 signed links
      payment.service.js     CCAvenue orders, encryption, payment results, enrolment
      form.service.js        website forms and their attachments
      data.service.js        the /rest/v1 data API          account.service.js   sign-in accounts
      storage.service.js     uploaded files (GridFS)        mail.service.js  emails (SMTP)
      chat.service.js + chat-engine.service.js   AI chat (the engine is shared with the portal dev server and tests)
    policies/ table-access.policy.js   who may read / add / change / delete each /rest/v1 table
    models/                one file per collection: <name>.model.js (e.g. user.model.js → "users")
      tables.js              /rest/v1 table name → model + id field          index.js   exports every model
    utils/                 api-error.js (ApiError) · helpers.js
  data/      courses.json (25 courses, lessons with S3 links) · website/*.json (first copy of the public page of each course, Google and job role pages, jobs, hackathons, search, coupons)
  scripts/   setup-db.js · seed-courses.js · sample-data.js · make-admin.js · dev-memory.js · make-postman.js
  test/      end-to-end tests (in-memory MongoDB)
```

## Run locally

```
cd Edutech/Edutech/backend
npm install
copy .env.example .env      # then fill in the keys (API-KEYS.md)
npm run setup               # check .env, connect, create indexes, load courses + website content
npm start                   # http://localhost:8787/health
```

New database (Atlas): put its connection string in MONGODB_URI, allow your IP in Atlas → Network Access, then
`npm run setup -- --admin you@ingageedutech.com` (sign up on the site first, or set ADMIN_PASSWORD in the same
terminal to create the account). It is safe to run again and prints what is in each collection.

No MongoDB at hand? `npm run dev:memory` starts an in-memory database with the courses loaded (data is lost on exit),
test AI replies, and a staff login `admin@ingage.test` / `Admin12345` for local testing only.

Tests: `npm test` (39 end-to-end tests against an in-memory database: accounts, data rules, files, email links,
course video links, CCAvenue orders and results).

## Make an admin or mentor

```
npm run make-admin -- someone@example.com admin     # or: mentor
```
The person signs up on the site first, then run this.

## Course videos (Amazon S3)

Course content is in MongoDB (`courses`); lesson videos and slides stay in the S3 bucket `ingage-lms`. Learners get
working links only for courses they are enrolled in, through `/api/media/…`, which sends them on to S3 (with a signed link
when the AWS keys are set, so the bucket can be private). Admin → Courses edits are saved to MongoDB.

To refresh `data/courses.json` after changing the portal's course files: `node scripts/export-courses.mjs` in
`../portal`, then `npm run seed -- --force` here (this overwrites Admin edits to those courses).

## Postman

`postman/` has a collection with every endpoint (68 requests with tests) and Local / Live environments. Import them in
Postman and **Run collection**; details in API-KEYS.md → "Testing with Postman". Regenerate with `npm run postman`.

## Deploy

1. MongoDB Atlas cluster (or your own server): connection string in `MONGODB_URI`.
2. Host this folder on any Node 20+ host (Render, Railway, a VPS with pm2 …): start command `npm start`, then run
   `npm run seed` once.
3. Settings on the host: `NODE_ENV=production` plus everything under "Required" in **API-KEYS.md**.
4. CCAvenue dashboard: redirect and cancel URL = `<PUBLIC_API_URL>/api/payments/ccavenue/response`.
5. Build the portal with the API address and copy it into the website:
   ```
   cd portal
   set INGAGE_API_URL=https://api.ingageedutech.com
   node scripts/build.mjs
   cd ..
   node scripts/sync-lms.mjs
   ```
   With `INGAGE_API_URL` the built portal leaves out its built-in course files: courses and video links come from this
   backend. Without it the portal runs in demo mode (everything stays in each browser).

Reference of every collection, field, endpoint and setting: `db-backup/InGage-Reference-Data.xlsx`.
