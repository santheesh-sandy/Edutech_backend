# InGage backend API

## Field names (one rule)

Every request and answer uses full camelCase names, the same as in MongoDB. An old short name (`t`, `txn`, `full_name`) is
refused with 400 in `/rest/v1`. If an example below still shows an old name, this table is right.

| Where | Names |
|---|---|
| Course (`course-catalog`) | `courseNumber`, `isDeleted`, `content`: `title`, `category`, `fee`, `durationHours`, `curriculum[].lessons[].fileUrl`, `quiz[].correctOption` … |
| Account (`/auth/v1`) | `id`, `email`, `details.fullName`, `signInMethod`, `linkedAccounts`; session: `expiresIn`, `expiresAt`, `user` |
| Progress (`learning-progress`) | `userId`, `lmsData`, `enrollments[]`: `courseNumber`, `transactionId`, `amountPaid`, `completedLessons` … |
| Payments | order request: `courseNumber`, `couponCode`, `billing.pinCode`; answer: `orderId`, `gatewayUrl`, `encryptedRequest`, `accessCode` |
| Columns of every table | `src/models/tables.js` |

The learning portal keeps short names inside its own pages; `portal/public/api-names.js` in the frontend translates them.
Not changed: the fields CCAvenue itself defines (`encRequest`, `access_code`, `encResp`).

Base address: `PUBLIC_API_URL` (e.g. `https://api.ingageedutech.com`). JSON in and out unless noted.
Signed-in calls send `Authorization: Bearer <access_token>` (from sign-up / log-in). Browsers may call only from
`ALLOWED_ORIGINS`. Errors look like `{ "error": "…", "message": "…", "code": "…" }` with an HTTP status.

```
React website / learning portal  ⇄  HTTP / REST  ⇄  routes → auth middleware → controllers → services → Mongoose models  ⇄  MongoDB
                                                                                   └→ Amazon S3 (videos)   └→ CCAvenue (payments)
```

Code: `src/routes/<feature>.routes.js` · `src/middleware/` · `src/controllers/` · `src/services/` · `src/models/<name>.model.js`. Name mapping: STRUCTURE.md.

Who: **anyone** = no sign-in needed · **user** = signed in · **owner** = only your own rows · **staff** = admin or mentor ·
**coordinator** = Admin → Ambassadors only, without approving or pausing; **industry** = Admin → Jobs & internships only (collection `staffMembers`; Admin → Users → Add staff login, or `npm run make-admin -- email@domain admin`).

**Test every endpoint in Postman:** import `postman/InGage-API.postman_collection.json` and
`postman/InGage-Local.postman_environment.json` (or `InGage-Live`), pick the environment, then **Run collection**
(48 requests, each with tests; they run in order and pass tokens and ids along). Locally start `npm run dev:memory` first.
Regenerate after API changes: `npm run postman`.

## 1. Health

| Method | Path | Who | Does |
|---|---|---|---|
| GET | `/health` | anyone | `{ ok: true }` when the server and MongoDB are up |

Each API has **one** address, and an address exists only if a page or staff work needs it. Removed addresses answer 404
(`test/api.test.js`, "removed APIs stay removed").

Login, session renewal and GET /auth/v1/user return the server's current role (student, mentor or admin) and isStaff flag on the user object. These fields control the interface. The server independently checks staff membership for protected requests.

Login and renewal set HttpOnly cookies. The JSON response includes user and expiry details. Deploy the backend before the website.

## 2. Accounts and sign-in (`/auth/v1`)

| Method | Path | Who | Body → answer |
|---|---|---|---|
| GET | `/auth/v1/login-options` | anyone | `{ googleClientId }`. Asked once, when someone clicks "Continue with Google" |
| POST | `/auth/v1/signup` | anyone | `{ email, password, details: { fullName, phone } }` (also `currentSituation`, `careerGoal`, `hoursPerWeek`: saved in the learner profile) → `{ user, session }` (session `null` when email confirmation is on) |
| POST | `/auth/v1/login` | anyone | `{ email, password }` → `{ expiresIn, expiresAt, user }` + HttpOnly cookies |
| POST | `/auth/v1/refresh-session` | refresh cookie | new session (each refresh token works once) |
| POST | `/auth/v1/google-login` | anyone | Google's token → session (account linked by email) |
| POST | `/auth/v1/otp` | anyone | `{ email, createUser, details, redirectTo }` → emails a sign-in link (Admin student invites use this) |
| POST | `/auth/v1/recover` | anyone | `{ email, redirectTo }` → emails a password-reset link |
| GET | `/auth/v1/verify?token=…&type=…` | anyone | the link in those emails: signs in once and redirects to the site with the session in the `#hash` |
| GET | `/auth/v1/user` | user | the signed-in account |
| PUT | `/auth/v1/user` | user | `{ password }` and/or `{ data: {…} }` → updated account |
| POST | `/auth/v1/logout?scope=global` | user | `{ refresh_token }` → 204; `scope=global` logs out every device |

Passwords: 8–72 characters with a letter and a number. Log-in is limited to 10 tries per 5 minutes per email; sign-up to
20 per hour per network; email links to 1 per minute per address.

## 3. Courses and videos (Amazon S3)

| Method | Path | Who | Does |
|---|---|---|---|
| GET | `/api/courses` | anyone | the header's COURSES menu: `{ data: [{ courseNumber, title, category, comingSoon?, learningStartsOn? }] }` (`learningStartsOn`: on sale, lessons open that day) |
| GET | `/rest/v1/course-catalog` | anyone | every course in full (what the portal loads): `courseNumber`, `isDeleted`, `content`. **Video / slide links and quiz questions only for enrolled learners and staff** (others get the number of questions) |
| GET | `/api/media/:token/<S3 key>` | link holder | opens one lesson file: checks the token, then **302** to the file on S3 (a signed S3 link when AWS keys are set) |

How video links work: course rows in MongoDB keep the permanent S3 addresses
(`https://ingage-lms.s3.ap-south-1.amazonaws.com/PCB+Design/Videos/…mp4`). When a learner enrolled in that course (or
staff) loads it, every S3 address is rewritten to `PUBLIC_API_URL/api/media/<token>/PCB+Design/Videos/…mp4`. The token
names the course, the learner, the S3 folders of that course, and expires after `MEDIA_LINK_HOURS`. Anyone else gets the
course with every file link empty. When Admin saves a course, media links are turned back into S3 addresses.

Load or update the courses: `npm run seed` (adds missing ones from `data/courses.json`), `npm run seed -- --force`
(overwrites). `data/courses.json` is made from the portal's course files with `node scripts/export-courses.mjs` (portal folder).

## 4. Payments: CCAvenue

| Method | Path | Who | Body → answer |
|---|---|---|---|
| POST | `/api/payments/ccavenue/order` | user | course: `{ course: <id>, coupon?: "INGAGE10", billing?: { name, phone, address, city, state, zip } }` |
| POST | `/api/payments/ccavenue/order` | anyone | Registration & payment form: `{ registration: { name, email, phone, college, course: "<program title>" } }` |
| | | | → `{ orderId, amount, url, encryptedRequest, accessCode }`. The page posts `encRequest` + `access_code` to `url` (CCAvenue). |
| POST | `/api/payments/ccavenue/response` | CCAvenue | form post `encResp` → decrypts, checks order id, amount and currency, then **303** to `SITE_URL/payment-success?order_id=…&kind=…&course=…` or `/payment-failed?…&status=…` |

- The fee is always taken from MongoDB (course `data.f` with the coupon rule, or the program price), never from the browser.
- Paid course order → `learner_state.enrollments.<course id> = { txn, inv, date, amt, list, cp, pm: "CCAvenue · <mode>", t, bill }`.
- Paid registration (Fee Payment form) → the course opens by itself: the enrolment is added to the account with that email, and the payment and course are kept in `studentRecords`. No account yet: it opens when they sign up with that email. Nobody approves it (`services/registration-access.js`).
- Each order is settled once; a repeated or late response cannot change a paid order.
- Order statuses (`payments` collection): `initiated` → `paid` / `failed` / `cancelled`.
- Without the CCAvenue keys the order call answers **503** and the page asks the learner to use WhatsApp.


## 5. Learning portal data (`/rest/v1`)

| Method | Path | Who | Does |
|---|---|---|---|
| GET | `/rest/v1/learner-dashboard` | user | own profile, learning progress and student record in one call; opens courses paid before signing up |
| GET | `/rest/v1/staff-dashboard` | staff | staff list, learners, progress, student records, questions and fee payments not opened yet, in one call |
| GET | `/rest/v1/course-catalog` | anyone | all courses (section 3) |

| Address | Collection | Holds | Read | Write |
|---|---|---|---|---|
| `learner-profiles` | `learnerProfiles` | name, phone, address, goal, education, résumé fields | owner, staff | owner (made at sign-up). Saving the name or phone also updates the sign-in account. |
| `learning-progress` | `learnerProgress` | paid courses, progress, quiz scores | owner, staff | owner |
| `mentor-questions` | `learnerQuestions` | learner questions and mentor answers | owner, staff | learners ask; staff answer / delete |
| `course-catalog` | `courses` | every portal course | anyone (links: enrolled / staff) | staff |
| `student-records` | `studentRecords` | one record per student (`ING-000001`): contact, college, courses, payments | staff; a student sees their own | staff, and the server after a payment |
| `college-registrations` | `collegeRegistrations` | College Registration form (`CR-2026-00001`), status, webinar, notes | staff | staff; the form uses `POST /api/college-registrations` |
| `course-batches` | `courseBatches` | batches of a course (`BAT-00001`) | staff | staff |

### What a request looks like

A body is only the data itself. Every answer is `{ "data": … }` (the course list alone is a plain list).

| To do | Method | Where | Body |
|---|---|---|---|
| read | GET | every address | – |
| add | POST | `mentor-questions`, `student-records`, `college-registrations`, `course-batches` | the fields, or a list of them |
| save (add, or change what is there) | PUT | `learner-profiles`, `learning-progress`, `course-catalog`, `student-records`, `college-registrations`, `course-batches` | the fields, or a list of them |
| change one | PATCH | `mentor-questions/<id>` | only the changed fields |
| delete | DELETE | `mentor-questions`, `student-records`, `college-registrations`, `course-batches` | `{ "ids": [ … ] }` (the code of the record) |

Example, a batch: `POST /rest/v1/course-batches`

```json
{ "batchName": "January A", "courseTitle": "Industrial IoT", "trainerName": "Kumar", "startsOn": "2027-01-10", "capacity": 50 }
```

→ `{ "data": { "batchCode": "BAT-00001", "batchName": "January A", …, "status": "open", "createdAt": "…" } }`

The server fills in what it already knows, so these are never sent: the account (`userId`, `email`), the course title,
the code of a new record, and who changed something and when (`createdAt`, `updatedAt` / `updatedBy`, `answeredAt` / `answeredBy`).
An empty box (company name, GST number …) is left out.

Reading: `GET /rest/v1/student-records?mine=true&limit=1`. All parts are optional:

| Part | Meaning |
|---|---|
| `<field>=<value>` | only records with this value; the id field takes several: `course-catalog?courseNumber=2,7` |
| `mine=true` | only the signed-in account's own |
| `since=<date>` | only records added after this time |
| `fields=a,b` | only these fields |
| `sort=-createdAt` | order; `-` = newest / highest first |
| `limit=20&offset=40` | a page of the list |

Access rules: `src/policies/table-access.policy.js`.

## 6. Sign-in accounts

| Method | Path | Who | Does |
|---|---|---|---|
| POST | `/api/admin/staff` | admin | `{ email, fullName, role: admin\|mentor\|coordinator\|industry, password?, redirectTo }` adds a staff login or changes its role → `{ id, email, role, passwordKept, emailSent }`. No password: a link to choose one is emailed. An account whose email is proven keeps its password |
| DELETE | `/api/admin/staff/:id` | admin | no Admin access any more; the account stays |
| GET | `/rest/v1/login-accounts` | staff | every sign-in account (no passwords) for Admin → Users |
| DELETE | `/rest/v1/login-accounts` | staff | `{ emails: [ … ] }` erases learners and their data; staff accounts and payment records are kept → `{ erased, kept }` |
| POST | `/rest/v1/confirm-password-setup` | user | marks the student record once the student has set a password |

## 7. Uploaded files (`/storage/v1`, kept in MongoDB GridFS)

| Method | Path | Who | Does |
|---|---|---|---|
| POST | `/storage/v1/object/<bucket>/<path>` | see below | upload; body = the file, `Content-Type` = its type, `x-upsert: true` to replace |
| POST | `/storage/v1/object/sign/<bucket>/<path>` | see below | `{ expiresIn }` → `{ signedURL }` (time-limited link) |
| GET | `/storage/v1/object/sign/<bucket>/<path>?token=…` | link holder | the file (supports `Range`, so videos seek) |

| Bucket | Path | Max | Upload | Read |
|---|---|---|---|---|
| `resumes` | `<user id>/resume.pdf` | 5 MB | owner | owner, staff |
| `course-media` | `c<course id>/<file>` | 50 MB | staff | staff, learners enrolled in that course |
| `receipts` | `registration/<file>` | 5 MB | anyone (fee form) | staff |

## 7b. Website forms (`/api/forms`)

Contact, Apply, Careers, Internships, course and Centre of Excellence enquiries and the Google program registrations
(the website sends them here when it is built with `VITE_API_URL`). Saved in the `websiteFormSubmissions` collection; staff
get an email at `FORM_NOTIFY_EMAIL` for each one, with the answers and the attached file. There is no API to read them: set
`FORM_NOTIFY_EMAIL` and `SMTP_URL`, or look in MongoDB. The same goes for online orders (`ccavenuePayments`), jobs (`jobOpenings`),
hackathons, coupons and search entries: change those in MongoDB.

| Method | Path | Who | Body → answer |
|---|---|---|---|
| POST | `/api/forms` | anyone | `{ type, subject, page, fields: { "Label": "value", … }, attachment?: { name, type, data: <base64> } }` → **201** `{ id, ok }`; a `program_registration` with CCAvenue set up also gets `payment: { orderId, amount: 499, payUrl }` |
| GET | `/api/payments/ccavenue/pay/:orderId` | link holder | program registration: a page that posts the order to CCAvenue (unpaid orders under 2 hours old) |

- Name, email and phone are read from the fields (labels containing "name", "email", "phone / mobile / WhatsApp").
  An email or a phone is required. Attachments: PDF, DOC, DOCX, PNG, JPG up to 10 MB, kept in GridFS (`files_form_files`),
  never reachable through `/storage`.
- The hidden `company_website` field (bots fill it) answers 201 and stores nothing.
- At most `FORM_RATE_LIMIT` (30) submissions per 10 minutes from one internet address, then **429**.
- Paid program registration → the submission's `payment.status` becomes `paid` (with the CCAvenue tracking id); the learner
  returns to `SITE_URL/payment-success?order_id=…&kind=program`.

## 7c. Website content (`/api/website`, read from MongoDB)

Courses, jobs, hackathons, search results and coupons. Page texts and policies are **not** in the API: they are JSON files in
the frontend (`ingage-frontend/src/mocks/`). Answers are `{ data }`; lists add
`pagination: { page, size, totalItems, totalPages }`. Only the fields a page shows are sent. Browsers may keep an answer for 60 seconds.

| Method | Path | Who | Answer |
|---|---|---|---|
| GET | `/api/website/courses?type=&category=&page=&size=` | anyone | course cards; `type` = `portal`, `google`, `jobRole`. All are in the collection `courses` |
| GET | `/api/website/courses/:slug` | anyone | one course page |
| GET | `/api/website/jobs?listingType=career` (or `apply`) | anyone | job openings |
| GET | `/api/website/hackathons` | anyone | active and previous hackathons |
| GET | `/api/website/search?q=` | anyone | website search results |
| GET | `/api/website/coupons/:code` | anyone | one coupon, 404 when unknown (20 tries per 5 minutes) |
| GET / POST | `/api/admin/website/courses` | staff | Admin → Courses: list / add Google and job role program pages (portal courses are saved through `PUT /rest/v1/course-catalog`) |
| PUT / DELETE | `/api/admin/website/courses/:id` | staff | change / remove |
| GET | `/api/live-jobs` | anyone | internships and jobs matched to the courses: `{ data, courses, updatedAt }` (collection `liveJobs`, collected every Friday, 6:00 am India time); no pay, no apply link. `?courses=1,6`: only these courses |
| GET | `/api/admin/live-jobs` | staff, industry | `{ data, added, courses, status }`: automatic openings, those added by staff (collection `companyOpenings`), also hidden ones; every course; the last update |
| POST | `/api/admin/live-jobs` | staff, industry | adds an opening: `{ courseNumbers, clientCompany, industrySector, employmentType, roleDomain, vacancies, eligibility, experience, location, salaryStipend, perksBenefits }`; courses, company, type, role and vacancies are needed |
| PUT · DELETE | `/api/admin/live-jobs/:id` | staff, industry | changes or deletes an added opening |
| POST | `/api/admin/live-jobs/refresh` | staff, industry | update now → `{ data: { found, matched, added, closed } }` |
| PATCH | `/api/admin/live-jobs/:id` | staff, industry | `{ isHidden: true \| false }`, either kind |

What each page calls (About, Contact, Center of Excellence, Webinar and the policy pages call nothing):

| Page | Calls |
|---|---|
| Home | nothing on opening; `courses?type=google` when the visitor scrolls to the programs |
| Course page | `courses/:slug`, `courses?type=…` (the "explore other" list) |
| Careers | `jobs?listingType=career` |
| Apply | `jobs?listingType=apply` |
| Hackathons | `hackathons` |
| Learning portal (`/courses`) | `/rest/v1/course-catalog`; after log-in `/rest/v1/learner-dashboard` (staff pages: `/rest/v1/staff-dashboard`) |
| Header menu · search box · coupon box | `/api/courses` + `courses?type=google` · `search` · `coupons/:code`, only when opened or used |

## 7d. Admin reports (`/api/admin`, staff only)

| Method · path | What it gives |
|---|---|
| `GET /api/admin/new-forms?since=<date>` | `{ data: [{ kind: 'college' \| 'question', text, sentAt }] }`: forms sent after that time (Admin asks once a minute) |
| `GET /api/admin/payment-errors?days=30&source=server\|browser&limit=200` | `{ data: [paymentErrors …], total }`, newest first (Admin → ⚠️ Payment errors) |
| `GET /api/admin/learner-detail?email=…` | `{ learner, isLinked, enrollments: [{ …, modules: [learnerModuleProgress …] }], quizzes: [{ …, questions: [{ question, chosenAnswer, correctAnswer, isCorrect }] }], certificates }` (Admin → Learners → a name or Details) |

| `GET /api/admin/media?courseNumber=7` | `{ data: [courseFileUploads …] }`: files Admin uploaded to S3 |
| `POST /api/admin/media` | `{ courseNumber, courseTitle, moduleNumber, lessonNumber, part: lesson\|module-video\|material, fileName, size }` → 201 `{ id, s3Key, fileUrl, contentType, uploadUrl }` (the browser PUTs the file to `uploadUrl`, straight to S3) |
| `PUT /api/admin/media/:id/file` | the file itself through the server, when the browser cannot reach S3 (bucket CORS); streamed on to S3 |
| `POST /api/admin/media/:id/finish` | checks the file is in S3 with the right size → `{ status: "uploaded", fileUrl }`; 409 when it is not |

Signed out: 401. Not staff: 403. A wrong file type: 400. Larger than `MEDIA_UPLOAD_MAX_MB`: 413. S3 not set up: 503 `s3_off`.

| Method · path | What it gives |
|---|---|
| `GET /api/admin/ambassadors` | `{ data: [{ id, ambassadorType, status, fullName, email, phone, college, department, referralCode, memberCount, isLearner … }] }`, newest first (Admin → Ambassadors; also for a coordinator, all but the PATCH: theirs has `isMine`, their one code CA-XXXXXX, made at the first visit) |
| `PATCH /api/admin/ambassadors/:id` | `{ status: active\|paused, pageUrl }`; the first approval sends the ambassador an email |
| `GET /api/admin/ambassadors/:id/members` | the same as `GET /api/ambassador/members` |
| `GET /api/admin/ambassadors/:id/message?pageUrl=` | the welcome message with the ambassador's link → `{ data: { subject, text, html } }`; 409 while not active |
| `POST /api/admin/ambassadors/:id/message` | `{ pageUrl }` emails that message (up to 3 an hour each) → `{ id, welcomeSentAt }`; 502 when the email could not be sent |

## 7e. Student and Faculty Ambassadors (`/api/ambassador`)

They log in with a password, with Google, or with the learner account they already have. The login is a cookie of its own, `ig_amb` (HttpOnly, 7 days, sent only to `/api/ambassador`), so learning and the ambassador page can be open together; logging out of the learner account ends it too. Answers are `{ data }`.

| Method · path | Body → answer |
|---|---|
| `POST /api/ambassador/join` | `{ ambassadorType: student\|faculty, fullName, email, phone, college, department, password }` → 201, logged in with `status: pending`; 409 when the email has an ambassador account |
| `POST /api/ambassador/login` | `{ email, password, ambassadorType }`; 403 `other_type` on the other kind's page |
| `POST /api/ambassador/google-login` | `{ accessToken, ambassadorType }` from Google's popup → logged in; no account yet: `{ data: { join: { email, fullName, joinToken } } }`, and `join` takes `joinToken` (1 hour) in place of `email` and `password` |
| `POST /api/ambassador/learner-login` | with the learner login (student dashboard → Ambassador): `{}`, or `{ email, password }` of an ambassador account to connect it to this learner once → the same answers (`join` also has `phone` and `college`); 403 `email_not_proven` when the email has an ambassador account and the learner never confirmed it |
| `POST /api/ambassador/logout` | ends the login in this browser |
| `GET /api/ambassador/me` | the ambassador; `referralCode` only while `active`; 401 when signed out |
| `GET /api/ambassador/members` | `{ totals: { members, learning, completed, averageProgress }, members: [{ fullName, joinedOn, lastSignInAt, status, progressPercent, courses: [{ courseTitle, progressPercent, isCompleted }] }] }`; no email, phone or payment; 403 `not_active` |
| `GET /api/ambassador/referral/:code` | checkout: `{ referralCode, fullName, ambassadorType }`; 400 `invalid_referral`, `own_referral` or `already_referred` |
| `POST /api/ambassador/forgot-password` | `{ email, pageUrl }` → the same answer whether or not the account exists |
| `POST /api/ambassador/reset-password` | `{ token, password }`; the link works once, for 24 hours |

The link `https://ingageedutech.com/courses?ref=SA-XXXXXX` keeps the code in the cookie `ig_ref` for 30 days. `/auth/v1/signup` and the first `/auth/v1/google-login` save the active ambassador as `users.referredBy`. `POST /api/payments/ccavenue/order` also takes `referralCode` (course, package and Fee Payment form): the price stays the same, and the buyer becomes the ambassador's member once it is paid, unless the account already has an ambassador.

## 8. AI chat

| Method | Path | Who | Body → answer |
|---|---|---|---|
| POST | `/api/chat` | anyone (from allowed sites) | `{ messages: [{ role, content }], … }` → `{ reply }`. Signed-in learners' courses and profile are added to the context. Limited to `RATE_LIMIT` messages a minute. |

## Commands

```
npm install          # once
npm start            # run (reads .env)
npm run dev          # run, restart on changes
npm run dev:memory   # try it with a temporary in-memory MongoDB, courses loaded, admin@ingage.test / Admin12345
npm run seed         # load the portal courses into MongoDB (-- --force to overwrite)
npm run make-admin -- someone@ingageedutech.com admin
npm test             # end-to-end tests (in-memory MongoDB)
```
