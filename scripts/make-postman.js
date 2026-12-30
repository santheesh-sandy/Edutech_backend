// Writes the Postman collection + environments for every backend API:  npm run postman
//   postman/InGage-API.postman_collection.json      import in Postman (File → Import), then run it with Collection Runner
//   postman/InGage-Local.postman_environment.json   local backend (npm run dev:memory → http://localhost:8787)
//   postman/InGage-Live.postman_environment.json    the live backend (fill in baseUrl and the staff account)
// Every request has tests; requests save the ids/tokens the next ones need, so run the folders in order.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'postman');
mkdirSync(out, { recursive: true });

const H = (k, v) => ({ key: k, value: v });
const jsonH = [H('Content-Type', 'application/json')];
const bearer = (tok) => [H('Authorization', 'Bearer {{' + tok + '}}')];
const url = (path) => {
  const [p, q] = path.split('?');
  const u = { raw: '{{baseUrl}}' + path, host: ['{{baseUrl}}'], path: p.replace(/^\//, '').split('/') };
  if (q) u.query = q.split('&').map((kv) => { const [key, value = ''] = kv.split('='); return { key, value }; });
  return u;
};
const status = (...codes) => `pm.test("status ${codes.join(' or ')}", () => pm.expect(pm.response.code).to.be.oneOf([${codes.join(',')}]));`;

function req(name, method, path, { body, headers = [], tests = [], pre = [], desc = '', noRedirect = false, raw } = {}) {
  const r = { name, request: { method, header: [...headers], url: url(path), description: desc } };
  if (body !== undefined) { r.request.header.push(...jsonH); r.request.body = { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } }; }
  if (raw) r.request.body = { mode: 'raw', raw: raw.text };
  const ev = [];
  if (pre.length) ev.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: pre } });
  if (tests.length) ev.push({ listen: 'test', script: { type: 'text/javascript', exec: tests } });
  if (ev.length) r.event = ev;
  // the sign-in is sent in the Authorization header, so one collection can act as a visitor, a learner and staff
  r.protocolProfileBehavior = { disableCookies: true, ...(noRedirect ? { followRedirects: false } : {}) };
  return r;
}
const folder = (name, description, item) => ({ name, description, item });

// the answer has no tokens: they are in the HttpOnly cookies ig_at (sign-in) and ig_rt (refresh)
const saveSession = (prefix) => [
  'const cookie = (n) => { const m = pm.response.headers.filter((h) => /^set-cookie$/i.test(h.key)).map((h) => h.value.match(new RegExp("^" + n + "=([^;]+)"))).find(Boolean); return m && decodeURIComponent(m[1]); };',
  `if (cookie("ig_at")) { pm.environment.set("${prefix}Token", cookie("ig_at")); pm.environment.set("${prefix}Refresh", cookie("ig_rt")); pm.environment.set("${prefix}Id", pm.response.json().user.id); }`,
  `pm.test("signed in", () => pm.expect(pm.environment.get("${prefix}Token")).to.be.a("string"));`,
];

const items = [
  folder('01 Health', 'Server and MongoDB status.', [
    req('Health', 'GET', '/health', { tests: [status(200), 'pm.test("ok", () => pm.expect(pm.response.json().ok).to.eql(true));'] }),
  ]),

  folder('02 Accounts (auth)', 'Sign-up, log-in (password / refresh / Google), the signed-in user, email links, log-out. The learner account is new on every run.', [
    req('Google button settings', 'GET', '/auth/v1/login-options', { tests: [status(200)] }),
    req('Sign up learner', 'POST', '/auth/v1/signup', {
      pre: ['pm.environment.set("learnerEmail", "learner" + Date.now() + "@example.test");'],
      body: { email: '{{learnerEmail}}', password: '{{learnerPassword}}', details: { fullName: 'Postman Learner', phone: '9876543210' } },
      tests: [status(200), 'pm.test("log in next", () => pm.expect(pm.response.json().needsLogin).to.eql(true));'],
    }),
    req('Log in (password)', 'POST', '/auth/v1/login', { body: { email: '{{learnerEmail}}', password: '{{learnerPassword}}' }, tests: [status(200), ...saveSession('learner')] }),
    req('Log in: wrong password is refused', 'POST', '/auth/v1/login', { body: { email: '{{learnerEmail}}', password: 'Wrong12345' }, tests: [status(400)] }),
    req('Refresh session', 'POST', '/auth/v1/refresh-session', { body: { refreshToken: '{{learnerRefresh}}' }, tests: [status(200), ...saveSession('learner')] }),
    req('Signed-in user', 'GET', '/auth/v1/user', { headers: bearer('learnerToken'), tests: [status(200), 'pm.test("same email", () => pm.expect(pm.response.json().email).to.eql(pm.environment.get("learnerEmail")));'] }),
    req('Update user data', 'PUT', '/auth/v1/user', { headers: bearer('learnerToken'), body: { details: { fullName: 'Postman Learner Two' } }, tests: [status(200)] }),
    req('No token → 401', 'GET', '/auth/v1/user', { tests: [status(401)] }),
    req('Password reset email', 'POST', '/auth/v1/recover', { body: { email: '{{learnerEmail}}', redirectTo: '{{siteOrigin}}/courses' }, tests: [status(200, 429)] }),
    req('Log in staff (admin)', 'POST', '/auth/v1/login', {
      desc: 'Needs a staff account: local dev:memory makes admin@ingage.test / Admin12345. Live: sign up on the site, then `npm run make-admin -- <email> admin`.',
      body: { email: '{{staffEmail}}', password: '{{staffPassword}}' }, tests: [status(200), ...saveSession('staff')],
    }),
  ]),

  folder('03 Courses & videos (S3)', 'Catalogue and course details. Lesson video/slide links are only given to enrolled learners and staff; they open S3 through /api/media.', [
    req('Courses of the header menu', 'GET', '/api/courses', { tests: [status(200), 'const c = pm.response.json().data.find(x => !x.comingSoon); pm.test("has an open course", () => pm.expect(c).to.be.an("object")); if (c) pm.environment.set("courseId", c.courseNumber);'] }),
    req('Course catalogue (staff: video links)', 'GET', '/rest/v1/course-catalog', { headers: bearer('staffToken'), tests: [status(200), 'const m = pm.response.text().match(/https?:[^"]*\\/api\\/media\\/[^"]+\\.(mp4|pdf|pptx?)/i); pm.test("has media links", () => pm.expect(m).to.not.be.null); if (m) pm.environment.set("mediaUrl", m[0].replace(/\\\\u0026/g, "&"));'] }),
    req('Open a lesson file (302 to S3)', 'GET', '/api/media/x', {
      noRedirect: true, pre: ['pm.request.url = pm.environment.get("mediaUrl");'],
      tests: [status(302), 'pm.test("goes to S3", () => pm.expect(pm.response.headers.get("Location")).to.match(/amazonaws\\.com/));'],
    }),
    req('Course catalogue (visitor: no video links)', 'GET', '/rest/v1/course-catalog', { tests: [status(200), 'pm.test("rows", () => pm.expect(pm.response.json().length).to.be.above(0));', 'pm.test("no S3 / media links for visitors", () => pm.expect(pm.response.text()).to.not.match(/amazonaws\\.com|\\/api\\/media\\//));'] }),
  ]),

  folder('04 Payments (CCAvenue)', 'Orders for courses (signed in) and the Registration & payment form. Without the CCAvenue keys the order calls answer 503.', [
    req('Course order (learner, coupon)', 'POST', '/api/payments/ccavenue/order', {
      headers: bearer('learnerToken'), body: { courseNumber: '{{courseId}}', couponCode: 'INGAGE10', billing: { name: 'Postman Learner', phone: '9876543210', address: '1 Main Street', city: 'Chennai', state: 'Tamil Nadu', pinCode: '600001' } },
      tests: [status(200, 503), 'if (pm.response.code === 200) { const j = pm.response.json(); pm.environment.set("orderId", j.orderId); pm.test("CCAvenue request", () => { pm.expect(j.encryptedRequest).to.match(/^[0-9a-f]+$/); pm.expect(j.gatewayUrl).to.match(/ccavenue\\.com/); }); }'],
    }),
    req('Course order without log-in → 401', 'POST', '/api/payments/ccavenue/order', { body: { courseNumber: '{{courseId}}' }, tests: [status(401, 503)] }),
    req('Registration order (no log-in)', 'POST', '/api/payments/ccavenue/order', { body: { registration: { name: 'Postman Student', email: 'student@example.test', phone: '9876543210', college: 'ABC College', course: 'Google Generative AI Program' } }, tests: [status(200, 503)] }),
    req('CCAvenue response with a bad message → payment-failed', 'POST', '/api/payments/ccavenue/response', {
      noRedirect: true, headers: [H('Content-Type', 'application/x-www-form-urlencoded')], raw: { text: 'encResp=00ff' },
      tests: [status(303), 'pm.test("to payment-failed", () => pm.expect(pm.response.headers.get("Location")).to.match(/payment-failed/));'],
    }),
  ]),

  folder('05 Website forms', 'Contact, Apply, Careers, Internships, course and CoE enquiries, program registrations (₹499 CCAvenue). Public. Staff get each one by email.', [
    req('Contact form', 'POST', '/api/forms', { body: { type: 'contact', subject: 'Website Enquiry – Courses', page: '/contact-us', fields: { 'Full name': 'Postman Visitor', Email: 'visitor@example.test', Phone: '9876543210', 'Enquiry type': 'Courses', Message: 'Please share the PCB course batch dates.' } }, tests: [status(201)] }),
    req('Application with CV (base64 PDF)', 'POST', '/api/forms', {
      body: { type: 'apply', subject: 'Job Application – Trainer – Postman', page: '/apply', fields: { 'Full name': 'Postman Applicant', Email: 'applicant@example.test', Phone: '9876543210', Role: 'Trainer' }, attachment: { name: 'cv.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n% Postman test CV\n').toString('base64') } },
      tests: [status(201)],
    }),
    req('Program registration (₹499 → CCAvenue link)', 'POST', '/api/forms', {
      body: { type: 'program_registration', subject: 'Program Registration – Google Data Analytics Program – Postman', page: '/google-certified-career-programs/data-analytics/', fields: { Program: 'Google Data Analytics Program', 'Complimentary course': 'Google Cyber Security Program', 'Full name': 'Postman Student', Email: 'student@example.test', 'WhatsApp number': '9876543210', 'College / Institution': 'ABC College' } },
      tests: [status(201), 'const p = pm.response.json().payment; if (p) { pm.environment.set("payUrl", p.payUrl); pm.test("₹499", () => pm.expect(p.amount).to.eql(499)); } else pm.environment.unset("payUrl");'],
    }),
    req('Payment page (posts to CCAvenue)', 'GET', '/api/payments/ccavenue/pay/x', {
      pre: ['const u = pm.environment.get("payUrl"); if (u) pm.request.url = u;'],
      tests: ['if (pm.environment.get("payUrl")) { ' + status(200) + ' pm.test("form to CCAvenue", () => pm.expect(pm.response.text()).to.match(/ccavenue\\.com/)); }'],
    }),
    req('Invalid form → 400', 'POST', '/api/forms', { body: { type: 'contact', fields: { Email: 'not-an-email' } }, tests: [status(400)] }),
  ]),

  folder('06 Data API', 'What the learning portal reads and saves. GET reads, POST adds, PUT saves, PATCH changes one, DELETE removes; a body is only the data itself (API.md, section 5). Access rules: src/policies/table-access.policy.js.', [
    req('My profile', 'GET', '/rest/v1/learner-profiles?mine=true', { headers: bearer('learnerToken'), tests: [status(200)] }),
    req('Update my profile', 'PUT', '/rest/v1/learner-profiles', { headers: bearer('learnerToken'), body: { careerGoal: 'Get an embedded systems job' }, tests: [status(200)] }),
    req('My progress & enrolments', 'GET', '/rest/v1/learning-progress?mine=true', { headers: bearer('learnerToken'), tests: [status(200)] }),
    req('Ask a doubt', 'POST', '/rest/v1/mentor-questions', { headers: bearer('learnerToken'), body: { question: 'How do I export Gerber files?', courseName: 'PCB Design', askedFrom: 'lms' }, tests: [status(200), 'pm.collectionVariables.set("questionNumber", pm.response.json().data.questionNumber);'] }),
    req('Doubts (staff)', 'GET', '/rest/v1/mentor-questions?sort=-askedAt&limit=20', { headers: bearer('staffToken'), tests: [status(200)] }),
    req('Answer the doubt (staff)', 'PATCH', '/rest/v1/mentor-questions/{{questionNumber}}', { headers: bearer('staffToken'), body: { answerText: 'File → Fabrication outputs → Gerbers.' }, tests: [status(200)] }),
    req('Delete the doubt (staff)', 'DELETE', '/rest/v1/mentor-questions', { headers: bearer('staffToken'), body: { ids: ['{{questionNumber}}'] }, tests: [status(200)] }),
    req('Student records (staff)', 'GET', '/rest/v1/student-records?sort=-createdAt&limit=50', { headers: bearer('staffToken'), tests: [status(200)] }),
    req('College registrations (staff)', 'GET', '/rest/v1/college-registrations?sort=-createdAt&limit=50', { headers: bearer('staffToken'), tests: [status(200)] }),
    req('Batches (staff)', 'GET', '/rest/v1/course-batches?sort=-createdAt&limit=50', { headers: bearer('staffToken'), tests: [status(200)] }),
    req('All accounts (staff)', 'GET', '/rest/v1/login-accounts', { headers: bearer('staffToken'), tests: [status(200)] }),
  ]),

  folder('07 Files (GridFS)', 'Résumé upload by the learner, a time-limited link, and the download.', [
    req('Upload my résumé', 'POST', '/storage/v1/object/resumes/{{learnerId}}/resume.txt', { headers: [...bearer('learnerToken'), H('Content-Type', 'text/plain'), H('x-upsert', 'true')], raw: { text: 'Postman Learner – résumé (test file)' }, tests: [status(200)] }),
    req('Signed link', 'POST', '/storage/v1/object/sign/resumes/{{learnerId}}/resume.txt', { headers: bearer('learnerToken'), body: { expiresIn: 600 }, tests: [status(200), 'pm.environment.set("signedUrl", pm.response.json().signedUrl);'] }),
    req('Download by signed link', 'GET', '/storage/v1/object/sign/x', { pre: ['pm.request.url = pm.environment.get("signedUrl");'], tests: [status(200), 'pm.test("file", () => pm.expect(pm.response.text()).to.include("résumé"));'] }),
    req("Someone else's file → refused", 'POST', '/storage/v1/object/sign/resumes/{{staffId}}/resume.txt', { headers: bearer('learnerToken'), body: { expiresIn: 60 }, tests: [status(400)] }),
  ]),

  folder('08 AI chat', 'Needs an Origin header from ALLOWED_ORIGINS (Postman does not send one by itself). Locally MOCK_AI=1 gives a demo reply.', [
    req('Ask the chatbot', 'POST', '/api/chat', { headers: [H('Origin', '{{siteOrigin}}'), ...bearer('learnerToken')], body: { messages: [{ role: 'user', content: 'Which course teaches PCB design?' }] }, tests: [status(200), 'pm.test("reply", () => pm.expect(pm.response.json().reply).to.be.a("string"));'] }),
    req('Without an allowed Origin → 403', 'POST', '/api/chat', { body: { messages: [{ role: 'user', content: 'hi' }] }, tests: [status(403)] }),
  ]),

  folder('08b Website content', 'Courses, jobs, hackathons, search and coupons of the public website, read from MongoDB. Staff change the program pages in Admin → Courses.', [
    req('Course cards', 'GET', '/api/website/courses?type=google&page=1&size=10', { tests: [status(200), 'pm.test("has pagination", () => pm.expect(pm.response.json().pagination.page).to.eql(1));'] }),
    req('Course page', 'GET', '/api/website/courses/generative-ai', { tests: [status(200)] }),
    req('Unknown course → 404', 'GET', '/api/website/courses/zzz-unknown', { tests: [status(404)] }),
    req('Internships and jobs matched to courses', 'GET', '/api/live-jobs', { tests: [status(200)] }),
    req('Jobs (Careers)', 'GET', '/api/website/jobs?listingType=career', { tests: [status(200)] }),
    req('Hackathons', 'GET', '/api/website/hackathons', { tests: [status(200)] }),
    req('Search', 'GET', '/api/website/search?q=cloud', { tests: [status(200)] }),
    req('Unknown coupon → 404', 'GET', '/api/website/coupons/NOPE', { tests: [status(404)] }),
    req('Program pages without sign-in → 401', 'GET', '/api/admin/website/courses', { tests: [status(401)] }),
    req('Program pages (staff)', 'GET', '/api/admin/website/courses', { headers: bearer('staffToken'), tests: [status(200)] }),
  ]),

  folder('09 Log-out', '', [
    req('Log out learner', 'POST', '/auth/v1/logout', { headers: bearer('learnerToken'), body: { refreshToken: '{{learnerRefresh}}' }, tests: [status(204)] }),
    req('Old refresh token no longer works', 'POST', '/auth/v1/refresh-session', { body: { refreshToken: '{{learnerRefresh}}' }, tests: [status(400, 401)] }),
  ]),
];

const collection = {
  info: {
    name: 'InGage EduTech API',
    description: 'Every endpoint of the InGage backend (Node.js + Express + MongoDB). Pick the "InGage Local" or "InGage Live" environment, then Run collection. Full reference: backend/API.md. Secret keys (MongoDB, CCAvenue, AWS, SMTP, AI) live only on the server in backend/.env — they are never sent from Postman.',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  item: items,
};

const env = (name, vals) => ({
  name, _postman_variable_scope: 'environment',
  values: Object.entries(vals).map(([key, value]) => ({ key, value, type: /Password|Token|Refresh/.test(key) ? 'secret' : 'default', enabled: true })),
});
const common = { learnerPassword: 'Passw0rd1', courseId: '2', learnerEmail: '', learnerToken: '', learnerRefresh: '', learnerId: '', staffToken: '', staffRefresh: '', staffId: '', orderId: '', payUrl: '', mediaUrl: '', signedUrl: '' };

writeFileSync(join(out, 'InGage-API.postman_collection.json'), JSON.stringify(collection, null, 2) + '\n');
writeFileSync(join(out, 'InGage-Local.postman_environment.json'), JSON.stringify(env('InGage Local', { baseUrl: 'http://localhost:8787', siteOrigin: 'http://localhost:5173', staffEmail: 'admin@ingage.test', staffPassword: 'Admin12345', ...common }), null, 2) + '\n');
writeFileSync(join(out, 'InGage-Live.postman_environment.json'), JSON.stringify(env('InGage Live', { baseUrl: 'https://api.ingageedutech.com', siteOrigin: 'https://ingageedutech.com', staffEmail: '', staffPassword: '', ...common }), null, 2) + '\n');
const n = items.reduce((s, f) => s + f.item.length, 0);
console.log(`postman/: ${n} requests in ${items.length} folders + Local and Live environments`);
