# MongoDB design (applied: database ingageEdutech)

Rules
- Names: camelCase, no underscores, full words (`createdAt`, not `created_at`; `learnerProgress`, not `learner_state`).
- Every document gets a real MongoDB **ObjectId** as `_id`. Numbers people see (course 1–25, doubt numbers, payment
  order numbers) are kept in their own clearly named field.
- Links between collections are ObjectIds named after what they point to: `userId`, `answeredBy`, `updatedBy`. Courses are linked by `courseNumber`.
- Flat (linear): every value is a top-level field. Lists of objects get their own collection (course modules, lessons,
  quiz questions, capstones), linked by ObjectId. Only short lists stay arrays (skills, job roles, enrolments,
  linked accounts) and only free-form data stays an object (`billing`, form `answers`, `lmsData`).
  Older nested documents are flattened with `npm run flatten-db`.
- The website keeps sending the names it uses today; the backend translates them in one place
  (`models/tables.js` and `models/content-names.js`). The website needs no changes.

Databases: `ingage` → **`ingageEdutech`** (live) · `ingage_qa` → **`ingageEdutechQa`** (QA).
The existing `ingage` database is left untouched as a backup; its data was copied across with `npm run copy-db`
(scripts/copy-to-new-names.js; for QA: `npm run copy-db -- --from ingage_qa --to ingageEdutechQa`).

## Collections

| Old collection | New collection | What it holds |
|---|---|---|
| users | **users** | accounts |
| refresh_tokens | **loginSessions** | signed-in sessions |
| email_tokens | **accountEmailLinks** | confirm / reset-password / invite links |
| staff | **staffMembers** | admins, mentors, Ambassador coordinators and Industry Connect |
| profiles | **learnerProfiles** | learner details |
| learner_state | **learnerProgress** | enrolments and course progress |
| doubts | **learnerQuestions** | doubts and answers |
| site_courses | **courses** | course content (+ job listings, hackathons) |
| payments | **ccavenuePayments** | CCAvenue payments |
| hub_records | **studentRecords / collegeRegistrations / courseBatches** | students · colleges · batches, one collection each |
| form_submissions | **websiteFormSubmissions** | Contact, Apply, Careers, enquiries |
| rate | **requestLimits** | server only |
| counters | **numberCounters** | server only |
| files_resumes / files_course_media / files_receipts / files_form_files | **resumeFiles / courseMediaFiles / paymentReceiptFiles / formAttachmentFiles** | uploaded files (GridFS) |

Website content (added December 2026; before that it was written in the React code):

| Collection | One document is | Found by |
|---|---|---|
| **jobOpenings** | one role on Careers or Apply | `listingType` + `jobCode` |
| **liveJobs** | one internship or job of another company that matches a course | `jobKey` |
| **companyOpenings** | one opening of a client company, added by staff | `_id` |
| **hackathons** | one hackathon | `hackathonCode` |
| **websiteSearchEntries** | one website search result | `entryCode` |
| **discountCoupons** | one coupon of the website price card | `couponCode` |

Page texts and policies are not in MongoDB: they are JSON files in `ingage-frontend/src/mocks/`.

All courses are in one collection, **courses**. `courseType` says what each one is:

| `courseType` | What it is | `courseNumber` | Edited in |
|---|---|---|---|
| `portal` | learners buy and study it. With a `slug` it also has a public page, `/courses/project-based/<slug>` | 1–25, new ones from 101 | Admin → Courses |
| `google` | a Google program: public page `/courses/<slug>`, listed under Explore and paid through the fee form. `fee` is the one price for all three. Its lessons are not in the portal | from 900001 | Admin → Courses → Google & job role pages |
| `jobRole` | a public page only, `/courses/<slug>` | from 900001 | the same |

A portal course's public page is made from the course itself: title, `fee`, `durationHours`, skills, outcomes, modules, capstone
projects and job roles. Only `slug`, `level`, `pageImage` and `pageDescription` belong to the page. `pageModules` and `pageProjects` are
shown until the course has a curriculum and capstone projects.

## How the collections are linked

```
users ─┬─ loginSessions, accountEmailLinks, staffMembers, learnerProfiles, learnerQuestions   (userId)
       ├─ learnerProgress.enrollments[] ── courseNumber ──┐
       └─ ccavenuePayments ───────────── courseNumber ──┤
                                                          ▼
                                                       courses ── courseModules ─┬─ courseLessons
                                                              └── courseCapstoneProjects └─ courseQuizQuestions
studentRecords ── email → users.email · courses[] = course titles · coursePayments[].orderNumber → ccavenuePayments
studentRecords.batchName → courseBatches.batchName or batchCode
collegeRegistrations, websiteFormSubmissions, website content collections: stand alone
```

## Fields

**users**: `_id` ObjectId · `email` · `passwordHash` · `fullName` · `phone` · `signInMethod` (email / google) ·
`linkedAccounts` [{ provider, providerUserId, linkedAt }] · `emailConfirmedAt` · `emailVerifiedAt` (proven by our email link or Google) · `lastSignInAt` · `createdAt`. Sign-in data only: address, city, state, college … are in **learnerProfiles** (same `userId`)

**loginSessions**: `_id` · `userId` · `tokenHash` · `createdAt` · `expiresAt`

**accountEmailLinks**: `_id` · `userId` · `purpose` (confirmEmail / signInLink / resetPassword) · `tokenHash` · `redirectTo` · `expiresAt`

**staffMembers**: `_id` · `userId` · `role` (admin / mentor / coordinator / industry) · `createdAt` · `loginsAfter` (only when the email was not proven yet)

**learnerProfiles**: `_id` · `userId` · `email` · `fullName` · `phone` · `college` · `address` · `city` · `state` · `pinCode` · `profilePhoto` ·
`currentSituation` · `careerGoal` · `hoursPerWeek` · `education` · `resumeFilePath` · `resumeFileName` · `resumeDetails` · `updatedAt`

**learnerProgress**: `_id` · `userId` · `enrollments` [{ courseNumber, transactionId, invoiceNumber, enrolledOn,
amountPaid, listPrice, paymentMethod, completedLessons [...], billing {…} }] · `lmsData` {…} · `updatedAt`

Four parts of `lmsData` have their own collections (the API still sends one `lmsData`; `models/learner-progress-parts.js`):

**learnerEnrollments** (one per learner per course; `_id` = enrollmentId): `userId` · `courseId` → courses · `courseNumber` · `courseTitle` · `status` (active / completed) · `progressPercent` · `completedLessons` · `capstoneCode` · payment (`invoiceNumber` · `transactionId` · `orderNumber` · `amountPaid` · `listPrice` · `couponCode` · `paymentMethod` · `billing`) · `enrolledOn` · `startedAt` · `completedAt` · `createdAt` · `updatedAt`

**learnerModuleProgress** (one per module of an enrolment, worked out by the server): `userId` · `enrollmentId` → learnerEnrollments · `courseNumber` · `moduleId` → courseModules · `moduleNumber` · `moduleTitle` · `lessonsDone` · `lessonsTotal` · `hasQuiz` · `quizPassed` · `progressPercent` · `createdAt` · `updatedAt`

**learnerQuizResults** (MCQ): `_id` · `userId` · `enrollmentId` → learnerEnrollments · `moduleId` → courseModules · `quizKey` (course1_module3_quiz) · `courseNumber` · `moduleNumber` · `moduleTitle` · `isFinished` · `score` · `totalQuestions` · `answers` (as shown) · `shownOrder` ({ `questionOrder` · `optionOrder` }, a shuffled test) · `questions` (in their own order) ([{ `questionNumber` · `question` · `options` · `chosenOption` · `chosenAnswer` · `correctOption` · `correctAnswer` · `isCorrect` }]) · `isShuffled` · `attempts` · `createdAt` · `updatedAt`

**courseFileUploads** (Admin uploads to Amazon S3, one per file): `courseNumber` · `courseTitle` · `moduleNumber` · `lessonNumber` · `part` (lesson / module-video / material) · `kind` (video / document) · `fileName` · `contentType` · `size` · `s3Key` ("PCB Design/Module 03/videos/…") · `fileUrl` · `status` (uploading / uploaded / failed) · `via` (direct / server) · `uploadedBy` → users · `uploadedByEmail` · `createdAt` · `uploadedAt`

**builtInQuizQuestions** (module tests written in the portal's code: course 1; loaded from `data/built-in-quizzes.json` by `npm run setup`): `courseNumber` · `moduleNumber` · `quizKey` · `moduleTitle` · `questionNumber` · `question` · `options` · `correctOption`

**learnerResumes**: `_id` · `userId` · `fullName` · `targetRole` · `email` · `phone` · `location` · `profileLink` · `summary` · `skills` · `projects` · `experience` · `education` · `certifications` · `languages`

**learnerJobApplications**: `_id` · `userId` · `jobIndex` · `applicationNumber` · `status` · `isApplied`

**learnerCertificates**: `_id` · `userId` · `enrollmentId` → learnerEnrollments · `courseId` → courses · `courseNumber` · `courseTitle` · `startedAt` (course started) · `completedAt` (course completed) · `issuedOn` · `createdAt` · `updatedAt`

**paymentErrors**: `_id` · `source` (server / browser) · `stage` (order, response, after-payment, pay-page, checkout, page:…) · `message` · `status` · `orderNumber` · `courseNumber` · `userId` · `email` · `amount` · `gateway` (what CCAvenue said, never card details) · `details` · `page` · `userAgent` · `createdAt` · `expiresAt` (removed after a year)

**learnerQuestions**: `_id` · `questionNumber` · `userId` · `courseName` · `question` · `askedFrom` · `askedAt` ·
`answerText` · `answeredBy` · `answeredAt`

**courses**: `_id` · `courseNumber` (1–25 and from 101; from 900001 = Google and job role pages; 999999 = job listings, 999998 = hackathons) · `isDeleted` · `isBuiltIn` ·
`updatedAt` · `updatedBy` · `title` · `category`, `icon`, `coverImage`, `summary`, `durationHours`, `fee`,
`deliveryMode`, `comingSoon`, `learningStartsOn` (yyyy-mm-dd, lessons open that day), `isHidden`, `skills`, `learningOutcomes`, `projectOutcomes`, `jobRoles`, `industries`,
`prerequisites`, `salaryRanges` [{ jobRole, minLakhs, maxLakhs }], `jobIndexes`, `mediaBaseUrl`, `moduleCount`, `capstoneCount`
(all top-level fields; job listings / hackathons rows have `kind` with `jobs` / `list`)

**courseModules**: `_id` · `courseId` · `courseNumber` · `moduleNumber` · `moduleCode` · `title` · `lessonCount` · `quizQuestionCount`

**courseLessons**: `_id` · `courseId` · `courseNumber` · `moduleId` · `lessonNumber` · `lessonCode` · `type` · `title` · `duration` · `fileUrl` · `text` · `alternateUrl`

**courseQuizQuestions**: `_id` · `courseId` · `courseNumber` · `moduleId` · `questionNumber` · `question` · `options` · `correctOption`

**courseModuleMaterials**: `_id` · `courseId` · `courseNumber` · `moduleId` · `lessonNumber` (not there = for the whole module) · `materialNumber` · `materialCode` · `title` · `fileUrl` (extra files of one lesson or module)

**courseCapstoneProjects**: `_id` · `courseId` · `courseNumber` · `capstoneNumber` · `capstoneCode` · `icon` · `title` · `brief` · `moduleNumbers` · `outcomes` · `tools` · `steps`

**studentRecords** (one per student, also before they have an account): `_id` · `studentCode` (ING-000001) · `fullName` · `email` (one record per email) · `phone` · `college` · `city` · `origin` · `courses` [title] · `coursePayments` [{ courseTitle, amount, orderNumber, paidAt }] · `batchName` · `status` (active / inactive) · `loginMethod` · `passwordSetAt` · `notes` · `updatedBy` · `createdAt` · `updatedAt`

**ambassadors**: `_id` · `ambassadorType` (student | faculty | coordinator: the one code of a coordinator login) · `status` (pending | active | paused) · `referralCode` (SA-XXXXXX | FA-XXXXXX | CA-XXXXXX, unique) · `email` (unique) · `passwordHash` (none: Google or learner login) · `googleAccountId` · `learnerUserId` (→ `users._id`, the learner account that may open it) · `emailVerifiedAt` · `fullName` · `phone` · `college` · `department` · `approvedAt` · `welcomeSentAt` · `lastSignInAt` · `createdAt`. A learner who signed up with the link has `users.referredBy` → `ambassadors._id`.

**collegeRegistrations**: `_id` · `registrationNumber` (CR-2026-00001) · `collegeName` · `collegeEmail` · `contactPersonName` · `mobileNumber` · `institutionType` · `studentCount` · `trainingInterest` · staff: `status` (new / contacted / scheduled / done) · `location` · `designation` · `departments` · `studyYear` · `webinarDate` · `notes` · `updatedBy` · `createdAt` · `updatedAt`


**courseBatches**: `_id` · `batchCode` (BAT-00001) · `batchName` · `courseTitle` · `trainerName` · `startsOn` · `timeZone` · `capacity` · `status` (open / running / completed / closed) · `notes` · `updatedBy` · `createdAt` · `updatedAt`

The old mixed `registrationsAndStudents` collection is copied into these with `npm run split:records` (shows what it would do; `-- --apply` writes; `npm run setup` does it too) and stays as a backup. `upiQrPayments` is not used any more.

`npm run tidy:db` checks the whole database and shows what is out of order (old field names, leftovers of deleted accounts, indexes, empty old collections, broken links); `-- --apply` fixes it and deletes no record: leftovers of deleted accounts are only counted (`--remove-leftovers` with `--apply` deletes them for good). It includes `split:records`. Payments are never removed.

**ccavenuePayments**: `_id` · `orderNumber` (sent to CCAvenue) · `purpose` (course / registration / program) · `userId` ·
`email` · `courseNumber` · `courseTitle` · `amount` · `status` (initiated / paid / failed / cancelled) ·
`trackingId` · `bankReference` · `paymentMode` · `gatewayMessage` · `billing` {…} · `registration` {…} · `accessOpenedAt` (the course was opened) · `recheckCount`, `recheckedAt` (asked at CCAvenue again: payment-recheck.js) · `createdAt` · `completedAt`


**websiteFormSubmissions**: `_id` · `formType` · `subject` · `pageUrl` · `name` · `email` · `phone` · `answers` {…} ·
`attachmentFileId` · `attachmentName` · `attachmentSize` · `attachmentType` · `status` (new / contacted / closed / spam) · `staffNote` ·
`paymentOrderNumber` · `paymentAmount` · `paymentStatus` · `paymentTrackingId` · `paymentMode` · `createdAt` · `updatedAt` · `updatedBy`

Every website content document also has `sortOrder` · `isActive` (false = hidden) · `createdAt` · `updatedAt` · `updatedBy`.

**courses**, public page fields: `courseType` · `slug` (unique; empty = no page) · `slugAliases`, `slugKeywords` (other addresses) · `sortOrder` ·
`level` · `pageImage` · `pageDescription` · `pageModules` · `pageProjects`. Google and job role pages also have `programTitle` · `programCode` (staff only) · `trackLabel` ·
`domainLabel` · `duration` · `courseDays` · `isHighDemand` · `originalPrice` · `hero` · `program` · `enrollment` · `projects` ·
`responsibilitiesSection` · `careerFlow` · `careerOpportunities` · `hiringCompanies`. They use `fee` for the price and `isHidden` to hide a page.

**jobOpenings**: `jobCode` · `listingType` (career / apply) · `title` · `department` · `location` · career: `type`, `level`,
`experience`, `about`, `responsibilities`, `requirements` · apply: `category`, `experienceLevel`, `applicationType`,
`targetJourney`, `description`, `highlights`, `skills`

**liveJobs** (collected every Friday): `jobKey` · `jobType` (Internship / Fresher job) · `title` · `companyName` ·
`location` · `cities` · `payText` · `monthlyPay` · `experience` · `applyLink` · `sourceName` · `courseNumbers` (→ courses) ·
`lastDateText` · `closesAt` · `checkedAt` · `isOpen` · `isHidden` (set by Admin) · `createdAt` · `updatedAt`.
The last update is in `numberCounters`, name `liveJobsUpdate`.

**companyOpenings** (Admin → Jobs & internships): `courseNumbers` (→ courses) · `clientCompany` · `industrySector` · `employmentType` (Full-time / Part-time / Internship / Contract / Freelance) ·
`roleDomain` · `vacancies` · `eligibility` · `experience` · `location` · `salaryStipend` · `perksBenefits` · `isHidden` · `createdBy` · `updatedBy` · `createdAt` · `updatedAt`

**hackathons**: `hackathonCode` · `eventStatus` (active / previous) · `title` · `subtitle` · `badge` · `domain` · `image` ·
`description` · `targetTools` · active: `registrationDeadline`, `finaleDate`, `prizePool`, `teamSize`, `eligibility`, `format` ·
previous: `year`, `prize`, `phases`, `winner`, `runnersUp`

**websiteSearchEntries**: `entryCode` · `title` · `category` · `categoryKey` · `badge` · `path` · `desc` · `keywords` (never sent to the browser)

**discountCoupons**: `couponCode` · `discountAmount` (rupees) · `message`. The portal checkout uses `PAYMENT_COUPONS` in `.env` instead.

## What changes for you
- Atlas shows the new database `ingageEdutech` with the collections above; `ingage` stays as a backup until you delete it.
- `MONGODB_DB`: `ingageEdutech` on the live server, `ingageEdutechQa` on QA, `ingageEdutechLocal` on your computer.
- On your computer only, for reference: `ingageLiveBackup` (copy of live, 12 Dec 2026) and `ingageOldLiveBackup` (copy of the older live database `ingage`).
- Everyone keeps their account and password; all signed-in users are signed out once (session ids change).
