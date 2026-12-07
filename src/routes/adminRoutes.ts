import { Router } from 'express';
import { getAdminDashboardStats } from '../controllers/dashboardController';
import {
  getUsers,
  getCandidates,
  getRecruiters,
  adminResetRecruiterPassword,
  getCompanies,
  getAdminJobs,
  getNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  getReports,
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  getSkills,
  getInterviews,
  getAdminApplications,
  updateApplicationStatus,
  deleteApplication,
  deleteCandidate,
  deleteRecruiter,
  getModerationItems,
  handleModerationAction,
  updateUserStatus,
  updateUserPassword,
  deleteUser,
  updateAdminJobStatus,
  sendBroadcastNotification,
  getEmailTemplates,
  getEmailTemplateByCode,
  updateEmailTemplate,
  testSendEmailTemplate,
  getEmailDeliveryLogs,
  deleteEmailDeliveryLog,
  dispatchEmailAnnouncement,
  remindInterview,
  getAdminSubscriptionConfig,
  updateAdminSubscriptionConfig,
  getAdminSubscriptionPayments,
  getAdminBranding,
  updateAdminBranding
} from '../controllers/adminController';
import { authenticate, authorize } from '../middleware/auth';
import { orasisService } from '../services/orasisService';

const router = Router();

router.use(authenticate, authorize('ADMIN'));

router.get('/dashboard', getAdminDashboardStats);
router.get('/users', getUsers);
router.patch('/users/:id/status', updateUserStatus);
router.patch('/users/:id/password', updateUserPassword);
router.delete('/users/:id', deleteUser);
router.get('/candidates', getCandidates);
router.delete('/candidates/:id', deleteCandidate);
router.get('/recruiters', getRecruiters);
router.post('/recruiters/:id/reset-password', adminResetRecruiterPassword);
router.delete('/recruiters/:id', deleteRecruiter);
router.get('/companies', getCompanies);
router.get('/jobs', getAdminJobs);
router.patch('/jobs/:id/status', updateAdminJobStatus);
router.get('/applications', getAdminApplications);
router.patch('/applications/:id/status', updateApplicationStatus);
router.delete('/applications/:id', deleteApplication);
router.get('/interviews', getInterviews);
router.post('/interviews/:id/remind', remindInterview);
router.get('/moderation', getModerationItems);
router.post('/moderation/action', handleModerationAction);
router.get('/notifications', getNotifications);
router.post('/notifications/broadcast', sendBroadcastNotification);
router.patch('/notifications/:id/read', markNotificationAsRead);
router.post('/notifications/mark-all-read', markAllNotificationsAsRead);

// Email Templates & Automation Endpoints
router.get('/email-templates', getEmailTemplates);
router.get('/email-templates/:code', getEmailTemplateByCode);
router.put('/email-templates/:code', updateEmailTemplate);
router.post('/email-templates/test-send', testSendEmailTemplate);
router.get('/email-delivery-logs', getEmailDeliveryLogs);
router.delete('/email-delivery-logs/:id', deleteEmailDeliveryLog);
router.post('/email-announcements/dispatch', dispatchEmailAnnouncement);

router.get('/reports', getReports);
router.get('/categories', getCategories);
router.post('/categories', createCategory);
router.patch('/categories/:id', updateCategory);
router.delete('/categories/:id', deleteCategory);
router.get('/skills', getSkills);

// Platform Branding & Identity
router.get('/branding', getAdminBranding);
router.put('/branding', updateAdminBranding);

// Recruiter PRO Plan Pricing & Monetization Config
router.get('/subscription-config', getAdminSubscriptionConfig);
router.put('/subscription-config', updateAdminSubscriptionConfig);
router.get('/subscription-payments', getAdminSubscriptionPayments);

// ORASIS Read-Only S2S Integration Endpoints (Admin Only)
router.get('/orasis/overview', async (req, res) => {
  const forceRefresh = req.query.refresh === 'true' || req.query.refresh === '1';
  const overview = await orasisService.getOverview(forceRefresh);
  return res.status(200).json(overview);
});

router.get('/orasis/candidates', async (req, res) => {
  const result = await orasisService.getCandidates({
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 50,
    search: typeof req.query.search === 'string' ? req.query.search : '',
    forceRefresh: req.query.refresh === 'true' || req.query.refresh === '1'
  });
  return res.status(200).json(result);
});

router.get('/orasis/jobs', async (req, res) => {
  const result = await orasisService.getJobs({
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 50,
    search: typeof req.query.search === 'string' ? req.query.search : '',
    forceRefresh: req.query.refresh === 'true' || req.query.refresh === '1'
  });
  return res.status(200).json(result);
});

router.get('/orasis/applications', async (req, res) => {
  const result = await orasisService.getApplications({
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 50,
    search: typeof req.query.search === 'string' ? req.query.search : '',
    forceRefresh: req.query.refresh === 'true' || req.query.refresh === '1'
  });
  return res.status(200).json(result);
});

export default router;

