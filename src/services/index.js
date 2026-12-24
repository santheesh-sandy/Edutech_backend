// Builds every service once and passes the ones each needs (business logic layer).
import { createMailer } from './mail.service.js';
import { createAuthService } from './auth.service.js';
import { createS3Service } from './s3.service.js';
import { createCourseService } from './course.service.js';
import { createDataService } from './data.service.js';
import { createAccountService } from './account.service.js';
import { createStorageService } from './storage.service.js';
import { createPaymentService } from './payment.service.js';
import { createChatService } from './chat.service.js';
import { createFormService } from './form.service.js';
import { createWebsiteService } from './website.service.js';
import { createCourseSyncService } from './course-sync.service.js';
import { createWebsiteAdminService } from './website-admin.service.js';
import { createAdminReportService } from './admin-report.service.js';
import { createDailyReportService } from './daily-report.service.js';
import { createAmbassadorService } from './ambassador.service.js';
import { createCourseMediaService } from './course-media.service.js';
import { createSkillPlansService } from './skill-plans.service.js';
import { createCollegeRegistrationService } from './college-registration.service.js';

export function createServices({ config, mailer = createMailer(config) }) {
  const auth = createAuthService({ config, mailer });
  const s3 = createS3Service(config);
  const courses = createCourseService({ config, s3 });
  // skill assessment, report and yearly packages (a package paid by CCAvenue starts here)
  const skillPlans = createSkillPlansService({ auth, config });
  const payments = createPaymentService({ config, skillPlans });
  const data = createDataService({ courses, s3 });
  return {
    mailer, auth, s3, courses, payments, skillPlans,
    forms: createFormService({ config, mailer, payments }),
    colleges: createCollegeRegistrationService({ config, mailer }),
    data,
    courseSync: createCourseSyncService({ s3, data }),
    accounts: createAccountService(),
    storage: createStorageService({ config, limit: auth.limit }),
    chat: createChatService({ config, auth }),
    website: createWebsiteService({ auth, config, courseService: courses }),
    websiteAdmin: createWebsiteAdminService(),
    adminReports: createAdminReportService(),
    ambassadors: createAmbassadorService({ config, auth, mailer }),
    dailyReport: createDailyReportService({ config, mailer }),
    courseMedia: createCourseMediaService({ config, s3, courses }),
  };
}
