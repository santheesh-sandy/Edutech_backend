# Backend structure and name mapping

Every request goes through the same layers. Each feature uses the same name in every layer:

```
request → routes/<feature>.routes.js → middleware → controllers/<feature>.controller.js
        → services/<feature>.service.js → models/<name>.model.js → MongoDB collection
```

File names: lower-case with dashes, then the layer: `online-payment.model.js`, `auth.middleware.js`,
`table-access.policy.js`. Model names are singular PascalCase (`OnlinePayment`); MongoDB collections are plural
camelCase (`ccavenuePayments`). Field names are camelCase full words; every `_id` is a MongoDB ObjectId.
Database: `ingageEdutech` (live, online), `ingageEdutechQa` (QA), `ingageEdutechLocal` (your computer). Field-by-field design: DATABASE-DESIGN.md.

## Features: API path → code

| Feature | API paths | Route | Controller | Service | Models |
|---|---|---|---|---|---|
| Health | `GET /health` | health.routes.js | health.controller.js | – | – |
| Accounts & sign-in | `/auth/v1/*` | auth.routes.js | auth.controller.js | auth.service.js, mail.service.js | User, LoginSession, EmailLink, StaffMember, LearnerProfile, RateLimit |
| Learning portal data | `/rest/v1/*` (list in API.md, section 5) | data.routes.js | data.controller.js | data.service.js, account.service.js | see "Data API tables"; account.service also uses User, LearnerProfile, StaffMember, StudentRecord |
| Uploaded files | `/storage/v1/object/*` | storage.routes.js | storage.controller.js | storage.service.js | LearnerProgress (who may open a file), GridFS `resumeFiles`, `courseMediaFiles`, `paymentReceiptFiles` |
| Courses & videos | `/api/courses`, `/api/media/*` | course.routes.js | course.controller.js | course.service.js, s3.service.js | Course, LearnerProgress |
| Payments | `/api/payments/*` | payment.routes.js | payment.controller.js | payment.service.js, payment-recheck.js (asks CCAvenue about unfinished orders), registration-access.js (opens a paid course) | OnlinePayment, Course, LearnerProgress, StudentRecord, WebsiteForm |
| Website forms | `POST /api/forms` | form.routes.js | form.controller.js | form.service.js | WebsiteForm, RateLimit, GridFS `formAttachmentFiles` |
| Website content | `/api/website/*`, staff: `/api/admin/website/courses` | website.routes.js | website.controller.js | website.service.js, website-admin.service.js | Course, JobOpening, Hackathon, SearchEntry, Coupon |
| AI chat | `/api/chat` | chat.routes.js | chat.controller.js | chat.service.js → chat-engine.service.js | LearnerProfile, LearnerProgress |

## Models → MongoDB collections

| Model | File | Collection | Found by | Holds |
|---|---|---|---|---|
| User | user.model.js | `users` | `_id`, `email` | email, password hash, name, phone, linked sign-in accounts |
| LoginSession | login-session.model.js | `loginSessions` | `tokenHash` | sign-in sessions (hashed, used once, expire) |
| EmailLink | email-link.model.js | `accountEmailLinks` | `tokenHash` | links in account emails (confirmEmail, signInLink, resetPassword) |
| StaffMember | staff-member.model.js | `staffMembers` | `userId` | admins, mentors, coordinators and Industry Connect |
| LearnerProfile | learner-profile.model.js | `learnerProfiles` | `userId` | name, phone, college, address, photo, resume |
| LearnerProgress | learner-progress.model.js | `learnerProgress` | `userId` | enrolments (a list), completed lessons and the rest of the LMS progress |
| LearnerEnrollment · LearnerModuleProgress | learner-enrollment / learner-module-progress.model.js | `learnerEnrollments` · `learnerModuleProgress` | `userId`+`courseNumber` · `enrollmentId`+`moduleNumber` | one document per enrolment (its `_id` is the enrollmentId) and per module of it; saved, read and linked in `models/learner-enrollments.js` (module progress, quiz questions and certificate dates are worked out there) |
| LearnerQuizResult · LearnerResume · LearnerJobApplication · LearnerCertificate | learner-quiz-result / learner-resume / learner-job-application / learner-certificate.model.js | `learnerQuizResults` · `learnerResumes` · `learnerJobApplications` · `learnerCertificates` | `userId` | one document per quiz, resume, job application, certificate; split from and joined back into `lmsData` in `models/learner-progress-parts.js` |
| PaymentError | payment-error.model.js | `paymentErrors` | `createdAt` · `orderNumber` · TTL `expiresAt` | every payment problem: CCAvenue answers (failed, cancelled, wrong amount, unreadable, unknown order), orders the server could not make, a paid order whose enrolment could not be saved, and what the browser met (checkout, a portal page that failed to draw) via `POST /api/payments/errors`; kept one year |
| BuiltInQuizQuestion | built-in-quiz-question.model.js | `builtInQuizQuestions` | `quizKey`+`questionNumber` | course 1's module tests (written in the portal, not in Admin → Courses), loaded from `data/built-in-quizzes.json` (made by the portal's `scripts/export-built-in-quizzes.mjs`) by `npm run setup`; quiz results of these tests get their questions from here |
| CourseMediaFile | course-media-file.model.js | `courseFileUploads` | `courseNumber`+`moduleNumber`+`createdAt` · `s3Key` | every file Admin uploaded to Amazon S3 (course-media.service, `/api/admin/media`): where it is in the bucket, who uploaded it, and whether it arrived |
| LearnerQuestion | learner-question.model.js | `learnerQuestions` | `questionNumber` | learner doubts and staff answers |
| Course | course.model.js | `courses` | `courseNumber` (999999 = jobs, 999998 = hackathons) | course details and public page, one flat document per course. `courseType` `google` / `jobRole` (from 900001) = public page only |
| CourseModule · CourseLesson · CourseQuizQuestion · CourseModuleMaterial · CourseCapstone | course-module / course-lesson / course-quiz-question / course-module-material / course-capstone.model.js | `courseModules` · `courseLessons` · `courseQuizQuestions` · `courseModuleMaterials` · `courseCapstoneProjects` | `courseId` (+ `moduleId`) | one document per module, lesson, quiz question, capstone; split and joined in `models/course-parts.js` |
| OnlinePayment | online-payment.model.js | `ccavenuePayments` | `orderNumber` | CCAvenue online payments |
| StudentRecord | student-record.model.js | `studentRecords` | `studentCode`, `email` | one record per student: contact, courses, payments |
| CollegeRegistration | college-registration.model.js | `collegeRegistrations` | `registrationNumber` | College Registration form and the follow-up by staff |
| Ambassador | ambassador.model.js | `ambassadors` | `referralCode` | Student and Faculty Ambassadors: their login and link; `users.referredBy` points here |
| CourseBatch | course-batch.model.js | `courseBatches` | `batchCode` | batches of a course |
| WebsiteForm | website-form.model.js | `websiteFormSubmissions` | `_id` | website forms |
| JobOpening | job-opening.model.js | `jobOpenings` | `listingType` + `jobCode` | roles on Careers and Apply |
| CompanyOpening | company-opening.model.js | `companyOpenings` | `_id` | openings of client companies, added to courses (`courseNumbers`) in Admin → Jobs & internships |
| LiveJob | live-job.model.js | `liveJobs` | `jobKey` | internships and jobs of other companies, collected every Friday and matched to courses (`courseNumbers`) |
| Hackathon | hackathon.model.js | `hackathons` | `hackathonCode` | Hackathons page |
| SearchEntry | search-entry.model.js | `websiteSearchEntries` | `entryCode` | website search |
| Coupon | coupon.model.js | `discountCoupons` | `couponCode` | website price card coupons |
| RateLimit | rate-limit.model.js | `requestLimits` | `key` | rate limits (server only, expire) |
| Counter | counter.model.js | `numberCounters` | `name` | number sequences (server only) |

Shared model settings: `models/model-base.js`. All models: `import { User, … } from '../models/index.js'`.
ObjectId helpers: `utils/ids.js`.

## Data API tables

`routes/data.routes.js` gives each address its table; `models/tables.js` gives each table its model and columns (camelCase,
the same as MongoDB). Who may read, add, change and delete: `policies/table-access.policy.js`.

| Address | Table (in the code) | Model | Id |
|---|---|---|---|
| `learner-profiles` | `profiles` | LearnerProfile | `userId` |
| `learning-progress` | `learner_state` | LearnerProgress | `userId` |
| `mentor-questions` | `doubts` | LearnerQuestion | `questionNumber` |
| `course-catalog` | `site_courses` | Course | `courseNumber` |
| `student-records` | `student_records` | StudentRecord | `studentCode` |
| `college-registrations` | `college_registrations` | CollegeRegistration | `registrationNumber` |
| `course-batches` | `course_batches` | CourseBatch | `batchCode` |
| – (no address; only inside the staff dashboard) | `staff` | StaffMember | `userId` |

## Other folders

| Folder | Files |
|---|---|
| `src/config/` | env.js (settings from `.env`) · database.js (MongoDB connection, indexes, GridFS) |
| `src/middleware/` | auth.middleware.js (attachUser, requireUser, requireStaff) · cors.middleware.js · error.middleware.js |
| `src/utils/` | api-error.js (ApiError) · helpers.js |
| `scripts/` | setup-db.js · seed-courses.js · seed-website.js · local-db.js · sample-data.js · make-admin.js · dev-memory.js · make-postman.js |
| `test/` | end-to-end API tests (in-memory MongoDB) |
