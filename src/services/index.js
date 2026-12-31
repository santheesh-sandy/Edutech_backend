// Builds every service once and passes the ones each needs (business logic layer).
import { createMailer } from './mail.service.js';
import { createAuthService } from './auth.service.js';
import { createS3Service } from './s3.service.js';
import { createCourseService } from './course.service.js';
import { createDataService } from './data.service.js';
import { createAccountService } from './account.service.js';
import { createStorageService } from './storage.service.js';
import { createPaymentService } from './payment.service.js';
import { createPaymentRecheck } from './payment-recheck.js';
import { createChatService } from './chat.service.js';
import { createFormService } from './form.service.js';
import { createWebsiteService } from './website.service.js';
import { createLiveJobsService } from './live-jobs.service.js';
import { createWebsiteAdminService } from './website-admin.service.js';
import { createAdminReportService } from './admin-report.service.js';
import { createDailyReportService } from './daily-report.service.js';
import { createAmbassadorService } from './ambassador.service.js';
import { createCompanyOpeningService } from './company-opening.service.js';
import { createCourseMediaService } from './course-media.service.js';
import { createSkillPlansService } from './skill-plans.service.js';
import { createCollegeRegistrationService } from './college-registration.service.js';

export function createServices({ config, mailer = createMailer(config), jobFetch, payFetch }) {
  const auth = createAuthService({ config, mailer });
  const s3 = createS3Service(config);
  const courses = createCourseService({ config, s3 });
  // skill assessment, report and yearly packages (a package paid by CCAvenue starts here)
  const skillPlans = createSkillPlansService({ auth, config });
  const payments = createPaymentService({ config, skillPlans });
  const companyOpenings = createCompanyOpeningService();
  const data = createDataService({ courses, s3 });
  return {
    mailer, auth, s3, courses, payments, skillPlans,
    paymentRecheck: createPaymentRecheck({ config, payments, fetch: payFetch }),
    forms: createFormService({ config, mailer, payments }),
    colleges: createCollegeRegistrationService({ config, mailer }),
    data,
    accounts: createAccountService({ auth }),
    storage: createStorageService({ config, limit: auth.limit }),
    chat: createChatService({ config, auth }),
    website: createWebsiteService({ auth, config, courseService: courses }),
    liveJobs: createLiveJobsService({ config, companyOpenings, fetch: jobFetch }),
    websiteAdmin: createWebsiteAdminService(),
    adminReports: createAdminReportService(),
    ambassadors: createAmbassadorService({ config, auth, mailer }),
    companyOpenings,
    dailyReport: createDailyReportService({ config, mailer }),
    courseMedia: createCourseMediaService({ config, s3, courses }),
  };
}
