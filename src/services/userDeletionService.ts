import fs from 'fs';
import path from 'path';
import { prisma } from '../server';
import { deleteCandidateStoreRecords } from '../utils/candidateProfileStore';
import { clearOtpForEmail } from '../controllers/authController';

const BACKEND_ROOT = path.join(__dirname, '../..');
const UPLOADS_DIR = path.join(BACKEND_ROOT, 'uploads');
const DELETED_USERS_FILE = path.join(BACKEND_ROOT, '.deleted-users-cache.json');
const JOB_ALERTS_FILE = path.join(BACKEND_ROOT, '.job-alerts.json');
const DISMISSED_CANDIDATES_FILE = path.join(BACKEND_ROOT, '.dismissed-candidates.json');
const JOBVETTA_CLICKS_FILE = path.join(BACKEND_ROOT, '.jobvetta-clicks.json');
const PAYMENT_HISTORY_FILE = path.join(BACKEND_ROOT, '.payment-history.json');
const PAYMENT_ORDERS_FILE = path.join(BACKEND_ROOT, '.payment-orders.json');
const SUBSCRIPTION_PAYMENTS_FILE = path.join(BACKEND_ROOT, '.subscription-payments.json');
const EMAIL_TEMPLATES_FILE = path.join(BACKEND_ROOT, '.email-templates.json');
const EMAIL_LOGS_FILE = path.join(BACKEND_ROOT, '.email-logs.json');

export interface DeletedUserInfo {
  role: 'CANDIDATE' | 'RECRUITER' | 'ADMIN';
  name?: string;
  email: string;
  deletedAt: string;
}

const loadDeletedStore = (): Record<string, DeletedUserInfo> => {
  try {
    if (fs.existsSync(DELETED_USERS_FILE)) {
      return JSON.parse(fs.readFileSync(DELETED_USERS_FILE, 'utf-8'));
    }
  } catch (err) {
    // Ignore cache load errors
  }
  return {};
};

const saveDeletedStore = (data: Record<string, DeletedUserInfo>) => {
  try {
    fs.writeFileSync(DELETED_USERS_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    // Ignore cache save errors
  }
};

export const rememberDeletedUser = (email: string, role: any, name?: string) => {
  const norm = (email || '').toLowerCase().trim();
  if (!norm) return;
  const store = loadDeletedStore();
  store[norm] = {
    email: norm,
    role: role || 'CANDIDATE',
    name: name || norm.split('@')[0],
    deletedAt: new Date().toISOString()
  };
  saveDeletedStore(store);
};

export const getDeletedUserInfo = (email: string): DeletedUserInfo | null => {
  const norm = (email || '').toLowerCase().trim();
  if (!norm) return null;
  const store = loadDeletedStore();
  return store[norm] || null;
};

export const removeDeletedUserInfo = (email: string) => {
  const norm = (email || '').toLowerCase().trim();
  if (!norm) return;
  const store = loadDeletedStore();
  if (store[norm]) {
    delete store[norm];
    saveDeletedStore(store);
  }
};

const filterJsonArrayFile = (filePath: string, predicate: (item: any) => boolean) => {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(raw)) return;
    const next = raw.filter(predicate);
    if (next.length !== raw.length) {
      fs.writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf-8');
    }
  } catch (err) {
    console.warn(`[USER_DELETION] Non-fatal JSON array cleanup error (${path.basename(filePath)}):`, err);
  }
};

const extractLocalUploadFileName = (fileUrl?: string | null): string | null => {
  if (!fileUrl) return null;
  const str = String(fileUrl).trim();
  if (!str) return null;
  if (str.startsWith('/api/resumes/') || str.startsWith('/uploads/') || str.startsWith('/api/uploads/')) {
    const rawName = decodeURIComponent(str.split('/').pop() || '');
    const cleanName = path.basename(rawName);
    return cleanName || null;
  }
  return null;
};

const deleteLocalUploadFilesSafely = async (fileUrls: Array<string | null | undefined>) => {
  const candidateNames = Array.from(
    new Set(fileUrls.map(extractLocalUploadFileName).filter((name): name is string => Boolean(name)))
  );
  for (const filename of candidateNames) {
    try {
      const fullPath = path.join(UPLOADS_DIR, filename);
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) continue;

      // Ensure no other remaining DB record points to the same file on disk
      const [otherResume, otherUser, otherCompany] = await Promise.all([
        prisma.resume.count({ where: { fileUrl: { contains: filename } } }),
        prisma.user.count({ where: { profileImage: { contains: filename } } }),
        prisma.company.count({ where: { logo: { contains: filename } } })
      ]);

      if (otherResume === 0 && otherUser === 0 && otherCompany === 0) {
        fs.unlinkSync(fullPath);
      }
    } catch {}
  }
};

/**
 * Permanently deletes any user (Candidate, Recruiter, or Admin) and completely wipes out
 * all their associated database records, JSON caches, and uploaded files.
 */
export async function permanentlyDeleteUser(targetId: string): Promise<{ success: boolean; message: string; deletedUser?: any }> {
  const cleanId = String(targetId).trim();
  if (!cleanId) {
    return { success: false, message: 'Invalid user or profile ID' };
  }

  const userInclude = {
    candidateProfile: {
      include: {
        resumes: true,
        applications: true
      }
    },
    recruiterProfile: {
      include: {
        company: true,
        jobs: true
      }
    }
  };

  // 1. Resolve user by ID, candidateProfile ID, or recruiterProfile ID
  let user = await prisma.user.findUnique({
    where: { id: cleanId },
    include: userInclude
  });

  if (!user) {
    const cand = await prisma.candidateProfile.findUnique({
      where: { id: cleanId },
      include: {
        user: {
          include: userInclude
        }
      }
    });
    if (cand) user = cand.user;
  }

  if (!user) {
    const rec = await prisma.recruiterProfile.findUnique({
      where: { id: cleanId },
      include: {
        user: {
          include: userInclude
        }
      }
    });
    if (rec) user = rec.user;
  }

  if (!user) {
    return { success: false, message: 'User account or profile not found in database' };
  }

  const userId = user.id;
  const userRole = user.role;
  const userEmail = (user.email || '').toLowerCase().trim();
  const userName = user.name;
  const candidateProfileId = user.candidateProfile?.id || null;
  const recruiterProfileId = user.recruiterProfile?.id || null;
  const recruiterCompanyId = user.recruiterProfile?.companyId || null;
  let companyDeleted = false;

  const filesToCleanup: Array<string | null | undefined> = [user.profileImage];
  if (user.candidateProfile?.resumes) {
    filesToCleanup.push(...user.candidateProfile.resumes.map((r) => r.fileUrl));
  }

  console.log(`[USER_DELETION] Starting full cascade deletion for ${userRole} ${userEmail} (${userId})`);

  // ==========================================
  // A. IF USER IS A CANDIDATE OR HAS CANDIDATE PROFILE:
  // ==========================================
  if (candidateProfileId) {
    const resumeIds = (user.candidateProfile?.resumes || []).map((r) => r.id);

    // A1. Delete ApplicationStatusHistory for applications submitted by this candidate or changed by this user
    await prisma.applicationStatusHistory.deleteMany({
      where: {
        OR: [
          { application: { candidateId: candidateProfileId } },
          { changedById: userId }
        ]
      }
    });

    // A2. Delete Applications submitted by candidate (or referencing candidate's resumes)
    await prisma.application.deleteMany({
      where: {
        OR: [
          { candidateId: candidateProfileId },
          ...(resumeIds.length > 0 ? [{ resumeId: { in: resumeIds } }] : [])
        ]
      }
    });

    // A3. Delete Interviews for candidate
    await prisma.interview.deleteMany({
      where: { candidateId: candidateProfileId }
    });

    // A4. Delete SavedJobs by candidate
    await prisma.savedJob.deleteMany({
      where: { candidateId: candidateProfileId }
    });

    // A5. Delete Resumes
    await prisma.resume.deleteMany({
      where: { candidateId: candidateProfileId }
    });

    // A6. Clear candidate skills associations
    try {
      await prisma.candidateProfile.update({
        where: { id: candidateProfileId },
        data: { skills: { set: [] } }
      });
    } catch {}

    // A7. Delete CandidateProfile record
    await prisma.candidateProfile.delete({
      where: { id: candidateProfileId }
    });
    console.log(`[USER_DELETION] Deleted CandidateProfile ${candidateProfileId}`);
  }

  // ==========================================
  // B. IF USER IS A RECRUITER OR HAS RECRUITER PROFILE:
  // ==========================================
  if (recruiterProfileId) {
    const recruiterJobs = await prisma.job.findMany({
      where: { recruiterId: recruiterProfileId },
      select: { id: true }
    });
    const jobIds = recruiterJobs.map((j) => j.id);

    if (jobIds.length > 0) {
      // B1. Delete ApplicationStatusHistory for all applications on recruiter's jobs
      await prisma.applicationStatusHistory.deleteMany({
        where: { application: { jobId: { in: jobIds } } }
      });

      // B2. Delete all applications submitted to recruiter's jobs
      await prisma.application.deleteMany({
        where: { jobId: { in: jobIds } }
      });

      // B3. Delete saved job entries for recruiter's jobs
      await prisma.savedJob.deleteMany({
        where: { jobId: { in: jobIds } }
      });

      // B4. Delete job skills
      await prisma.jobSkill.deleteMany({
        where: { jobId: { in: jobIds } }
      });

      // B5. Delete interviews tied to these jobs
      await prisma.interview.deleteMany({
        where: { jobId: { in: jobIds } }
      });

      // B6. Delete recruiter's jobs
      await prisma.job.deleteMany({
        where: { id: { in: jobIds } }
      });
      console.log(`[USER_DELETION] Deleted ${jobIds.length} job(s) and their applicant pipelines for recruiter`);
    }

    // B7. Delete any interviews where recruiter was host
    await prisma.interview.deleteMany({
      where: { recruiterId: recruiterProfileId }
    });

    // B8. Delete RecruiterProfile
    await prisma.recruiterProfile.delete({
      where: { id: recruiterProfileId }
    });
    console.log(`[USER_DELETION] Deleted RecruiterProfile ${recruiterProfileId}`);

    // B9. If company has no remaining recruiters and no jobs, clean it up completely
    if (recruiterCompanyId) {
      const remainingRecruiters = await prisma.recruiterProfile.count({ where: { companyId: recruiterCompanyId } });
      const remainingJobs = await prisma.job.count({ where: { companyId: recruiterCompanyId } });
      if (remainingRecruiters === 0 && remainingJobs === 0) {
        try {
          if (user.recruiterProfile?.company?.logo) {
            filesToCleanup.push(user.recruiterProfile.company.logo);
          }
          await prisma.company.delete({ where: { id: recruiterCompanyId } });
          companyDeleted = true;
          console.log(`[USER_DELETION] Cleaned up empty company ${recruiterCompanyId}`);
        } catch {}
      }
    }
  }

  // ==========================================
  // C. COMMON USER-LEVEL DB CLEANUP:
  // ==========================================
  // C1. Delete any remaining status history authored by user
  await prisma.applicationStatusHistory.deleteMany({
    where: { changedById: userId }
  }).catch(() => {});

  // C2. Delete Notifications
  await prisma.notification.deleteMany({
    where: { userId }
  });

  // C3. Delete Messages & Conversations
  try {
    const userConversations = await prisma.conversation.findMany({
      where: { participants: { some: { id: userId } } },
      select: { id: true }
    });
    for (const conv of userConversations) {
      await prisma.message.deleteMany({ where: { conversationId: conv.id } });
      await prisma.conversation.delete({ where: { id: conv.id } });
    }
    await prisma.message.deleteMany({ where: { senderId: userId } });
  } catch (err) {
    console.error('[USER_DELETION] Non-fatal error cleaning messages:', err);
  }

  // C4. Delete AdminAuditLog
  try {
    await prisma.adminAuditLog.deleteMany({
      where: {
        OR: [
          { userId },
          { entityId: userId }
        ]
      }
    });
  } catch (err) {
    console.error('[USER_DELETION] Non-fatal error cleaning audit logs:', err);
  }

  // C5. Delete the User account record itself!
  await prisma.user.delete({
    where: { id: userId }
  });

  // ==========================================
  // D. FILE-BACKED STORES & UPLOADED FILES CLEANUP:
  // ==========================================
  // Clear extended candidate profile, Pro status, and pending OTPs
  deleteCandidateStoreRecords([userId, candidateProfileId, userEmail]);
  clearOtpForEmail(userEmail);
  removeDeletedUserInfo(userEmail);

  // Clear job alerts created by deleted user
  filterJsonArrayFile(JOB_ALERTS_FILE, (item) => {
    const itemUserId = String(item?.userId || '').trim();
    const itemEmail = String(item?.email || '').toLowerCase().trim();
    return itemUserId !== userId && (!userEmail || itemEmail !== userEmail);
  });

  // Clear JobVetta redirect clicks for deleted user
  filterJsonArrayFile(JOBVETTA_CLICKS_FILE, (item) => String(item?.candidateUserId || '').trim() !== userId);

  // Clear candidate payment history/orders & recruiter subscription payments
  filterJsonArrayFile(PAYMENT_HISTORY_FILE, (item) => {
    const itemUserId = String(item?.userId || '').trim();
    const itemEmail = String(item?.email || '').toLowerCase().trim();
    return itemUserId !== userId && (!userEmail || itemEmail !== userEmail);
  });
  filterJsonArrayFile(PAYMENT_ORDERS_FILE, (item) => {
    const itemUserId = String(item?.userId || '').trim();
    const itemEmail = String(item?.email || '').toLowerCase().trim();
    return itemUserId !== userId && (!userEmail || itemEmail !== userEmail);
  });
  filterJsonArrayFile(SUBSCRIPTION_PAYMENTS_FILE, (item) => {
    const itemRecId = String(item?.recruiterId || '').trim();
    const itemRecEmail = String(item?.recruiterEmail || '').toLowerCase().trim();
    return (
      (!recruiterProfileId || itemRecId !== recruiterProfileId) &&
      (!userEmail || itemRecEmail !== userEmail)
    );
  });

  // Clear dismissed candidates file references
  try {
    if (fs.existsSync(DISMISSED_CANDIDATES_FILE)) {
      const dismissed = JSON.parse(fs.readFileSync(DISMISSED_CANDIDATES_FILE, 'utf-8')) as Record<string, string[]>;
      let changed = false;
      if (recruiterProfileId && recruiterProfileId in dismissed) {
        delete dismissed[recruiterProfileId];
        changed = true;
      }
      const removeIds = [userId, candidateProfileId].filter((v): v is string => Boolean(v));
      if (removeIds.length > 0) {
        for (const [k, list] of Object.entries(dismissed)) {
          if (Array.isArray(list)) {
            const filtered = list.filter((entry) => !removeIds.includes(String(entry)));
            if (filtered.length !== list.length) {
              dismissed[k] = filtered;
              changed = true;
            }
          }
        }
      }
      if (changed) {
        fs.writeFileSync(DISMISSED_CANDIDATES_FILE, JSON.stringify(dismissed, null, 2), 'utf-8');
      }
    }
  } catch {}

  // Clear email logs & company-specific email templates
  const deletedCompanyKeys = [
    recruiterProfileId,
    companyDeleted ? recruiterCompanyId : null
  ].filter((v): v is string => Boolean(v));

  filterJsonArrayFile(EMAIL_LOGS_FILE, (item) => {
    const itemEmail = String(item?.recipientEmail || '').toLowerCase().trim();
    const itemComp = String(item?.companyId || '').trim();
    return (!userEmail || itemEmail !== userEmail) && (!itemComp || !deletedCompanyKeys.includes(itemComp));
  });

  if (deletedCompanyKeys.length > 0) {
    try {
      if (fs.existsSync(EMAIL_TEMPLATES_FILE)) {
        const templates = JSON.parse(fs.readFileSync(EMAIL_TEMPLATES_FILE, 'utf-8')) as Record<string, any>;
        let changed = false;
        for (const [k, tpl] of Object.entries(templates)) {
          const tplCompanyId = String(tpl?.companyId || '').trim();
          const keyMatchesCompany = deletedCompanyKeys.some((cid) => k.startsWith(`${cid}::`) || tplCompanyId === cid);
          if (keyMatchesCompany) {
            delete templates[k];
            changed = true;
          }
        }
        if (changed) {
          fs.writeFileSync(EMAIL_TEMPLATES_FILE, JSON.stringify(templates, null, 2), 'utf-8');
        }
      }
    } catch {}
  }

  // Delete uploaded files on disk (resumes / avatars / deleted company logo)
  await deleteLocalUploadFilesSafely(filesToCleanup);

  console.log(`[USER_DELETION] Successfully purged User ${userEmail} (${userId}) and all associated data`);

  return {
    success: true,
    message: `${userRole} account and all associated data permanently deleted.`,
    deletedUser: { id: userId, email: userEmail, role: userRole, name: userName }
  };
}

