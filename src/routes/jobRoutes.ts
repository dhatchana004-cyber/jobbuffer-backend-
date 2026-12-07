import { Router } from 'express';
import { prisma } from '../server';
import { dispatchApplicationConfirmation } from '../utils/applicationNotifications';
import { jobvettaService, getVerifiedCareerUrl, getCompanyLogo } from '../services/jobvettaService';
import path from 'path';
import fs from 'fs';
import {
  getCandidateExtendedDetails,
  isCandidatePro,
  normalizeEducationRecords,
  saveCandidateProfile
} from '../utils/candidateProfileStore';
import { decodeOptionalAuthUser } from '../middleware/auth';

const router = Router();

/**
 * Normalize Prisma JobSkill join objects or plain strings into clean skill name strings.
 */
const normalizeJobSkills = (skills: unknown): string[] => {
  if (!Array.isArray(skills)) return [];
  return skills
    .map((item: any) =>
      typeof item === 'string'
        ? item.trim()
        : String(item?.skill?.name || item?.name || '').trim()
    )
    .filter(Boolean);
};

/**
 * 1. GET /api/jobs & /api/v1/jobs
 * Unified endpoint for candidates: supports searching both JoBuffer native jobs
 * and live external Jobvetta openings across India with 30-minute caching.
 */
router.get('/', async (req, res) => {
  try {
    const {
      q,
      search,
      location,
      source = 'ALL',
      days = 60,
      limit = 1000,
      refresh,
      urgent
    } = req.query;

    const queryText = (q || search || '') as string;
    const locationText = (location || '') as string;
    const forceRefresh = refresh === 'true' || refresh === '1';
    const isUrgentFilter = urgent === 'true' || urgent === '1';

    let internalJobs: any[] = [];
    let externalJobs: any[] = [];

    // Fetch internal JoBuffer database jobs posted by direct employers
    if (source === 'ALL' || source === 'INTERNAL' || source === 'DIRECT' || source === 'JOBUFFER' || source === 'JOBBUFFER' || source === 'ORASSYS') {
      const whereClause: any = {
        status: 'PUBLISHED',
        NOT: [
          { id: { startsWith: 'jobvetta_' } },
          { id: { startsWith: 'jv_' } }
        ]
      };

      if (isUrgentFilter) {
        whereClause.isUrgent = true;
      }

      if (queryText && queryText.trim()) {
        whereClause.OR = [
          { title: { contains: queryText.trim(), mode: 'insensitive' } },
          { description: { contains: queryText.trim(), mode: 'insensitive' } },
          { requirements: { contains: queryText.trim(), mode: 'insensitive' } }
        ];
      }

      if (locationText && locationText.trim() && locationText.toLowerCase() !== 'all' && locationText.toLowerCase() !== 'india') {
        whereClause.location = { contains: locationText.trim(), mode: 'insensitive' };
      }

      const dbJobs = await prisma.job.findMany({
        where: whereClause,
        include: {
          company: {
            select: { id: true, name: true, logo: true, headquarters: true, website: true }
          },
          category: true,
          skills: {
            include: { skill: true }
          }
        },
        orderBy: { createdAt: 'desc' }
      });

      internalJobs = dbJobs.map((j) => {
        const resolvedLogo = getCompanyLogo(j.company?.name || (j as any).department, j.company?.logo);
        const finalLogo = compactCompanyLogo(resolvedLogo, j.company?.id);
        return {
          ...j,
          skills: normalizeJobSkills((j as any).skills),
          logo: finalLogo,
          company: {
            ...j.company,
            logo: finalLogo
          },
          isUrgent: Boolean((j as any).isUrgent),
          isExternal: false,
          source: 'JOBBUFFER',
          externalUrl: null,
          applyUrl: `/api/jobs/${j.id}/apply`
        };
      });
    }

    // Fetch verified partner openings across India with caching and daily sync
    if (source === 'ALL' || source === 'EXTERNAL' || source === 'PARTNER' || source === 'VERIFIED_PARTNER' || source === 'JOBVETTA') {
      try {
        const extResult = await jobvettaService.searchJobs({
          q: queryText,
          location: locationText,
          days: Number(days) || 60,
          limit: Number(limit) || 1000,
          forceRefresh
        });
        externalJobs = (extResult.jobs || [])
          .filter(j => !isUrgentFilter || Boolean((j as any).isUrgent))
          .map(j => ({
            ...j,
            source: 'Verified Partner'
          }));
      } catch (extErr) {
        console.warn('Partner feed fallback notice:', extErr);
      }
    }

    // Deduplicate combined direct & partner postings
    const seenJobIds = new Set<string>();
    const combined = [...internalJobs, ...externalJobs].filter(job => {
      const jId = String(job.id || (job as any)._id || '');
      if (!jId || seenJobIds.has(jId)) return false;
      seenJobIds.add(jId);
      return true;
    });

    const diversified = interleaveJobsByCompany(combined);
    return res.status(200).json(diversified);
  } catch (error) {
    console.error('Error fetching jobs:', error);
    return res.status(500).json({ message: 'Error fetching jobs' });
  }
});

/**
 * 2. GET /api/jobs/jobvetta
 * Unified partner openings endpoint (branded cleanly without vendor naming in UI payloads)
 */
router.get('/jobvetta', async (req, res) => {
  try {
    const { q, search, location, days = 60, limit = 1000, refresh } = req.query;
    const result = await jobvettaService.searchJobs({
      q: (q || search || '') as string,
      location: (location || '') as string,
      days: Number(days) || 60,
      limit: Number(limit) || 1000,
      forceRefresh: refresh === 'true' || refresh === '1'
    });

    return res.status(200).json({
      success: true,
      data: (result.jobs || []).map(j => ({ ...j, source: 'Verified Partner' })),
      meta: {
        total: result.totalCount,
        fromCache: result.fromCache,
        rateLimitRemaining: result.rateLimitRemaining,
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('Error fetching partner openings:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch openings',
      data: []
    });
  }
});

/**
 * 3. GET /api/jobs/jobvetta/cache-status
 * Monitoring endpoint displaying cache health, 1-day sync status, rate limits, and cleanup telemetry
 */
router.get('/jobvetta/cache-status', (req, res) => {
  const stats = jobvettaService.getStats();
  return res.status(200).json({
    status: 'healthy',
    cachingStrategy: 'In-Memory + Persistent 1-Day Cumulative Catalog + Disk Cache',
    ...stats
  });
});

/**
 * 4. POST /api/jobs/jobvetta/sync
 * Trigger Jobvetta daily cumulative job sync (appends new jobs without wiping old ones)
 */
router.post('/jobvetta/sync', async (req, res) => {
  try {
    const dueOnly = req.query.dueOnly === 'true' || req.query.dueOnly === '1';
    const syncResult = await jobvettaService.syncDailyJobs(!dueOnly);
    return res.status(200).json({
      message: syncResult.synced
        ? `Partner daily sync completed (+${syncResult.addedCount} jobs added).`
        : syncResult.reason,
      ...syncResult
    });
  } catch (error: any) {
    console.error('Error triggering partner daily sync:', error);
    return res.status(500).json({ message: 'Failed to sync partner jobs', error: error?.message });
  }
});

/**
 * 5. POST /api/jobs/jobvetta/cleanup
 * Trigger automatic cache cleanup & freshness pruning
 */
router.post('/jobvetta/cleanup', (req, res) => {
  const result = jobvettaService.runAutomaticCleanup();
  return res.status(200).json({
    message: 'Job freshness and cache cleanup executed successfully.',
    ...result,
    timestamp: new Date().toISOString()
  });
});

/**
 * 5. GET /api/jobs/jobvetta/redirect/:id & /api/jobs/external/:id/apply
 * Redirect candidate directly to original employer application website and log analytics
 */
const handleExternalRedirect = async (req: any, res: any) => {
  try {
    const jobId = req.params.id;
    const candidateUserId = req.query.userId || req.query.candidateId;

    const job = await jobvettaService.getJobById(jobId);
    const targetUrl = job?.externalUrl || getVerifiedCareerUrl(job?.company?.name || 'Company');

    // Log the application redirect
    if (job) {
      jobvettaService.logApplyRedirect(job.id, candidateUserId ? String(candidateUserId) : undefined);
    }

    // Redirect to original application website
    return res.redirect(302, targetUrl);
  } catch (error: any) {
    console.error('Error redirecting to external job:', error);
    return res.redirect(302, 'https://www.google.com/search?q=india+jobs+careers');
  }
};

router.get('/jobvetta/redirect/:id', handleExternalRedirect);
router.get('/external/:id/apply', handleExternalRedirect);

function compactCompanyLogo(logo: string | null | undefined, companyId?: string | null): string | null {
  if (!logo || typeof logo !== 'string') return null;
  if (logo.startsWith('data:image/') && logo.length > 2048 && companyId) {
    return `/api/jobs/company-logo/${companyId}`;
  }
  return logo;
}

function interleaveJobsByCompany(jobs: any[]): any[] {
  if (!Array.isArray(jobs) || jobs.length <= 1) return jobs;
  const buckets = new Map<string, any[]>();
  for (const job of jobs) {
    const rawCompany = String(job?.company?.name || job?.companyName || 'company').trim().toLowerCase();
    const key = rawCompany || 'company';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(job);
  }
  const orderedBuckets = Array.from(buckets.values());
  const result: any[] = [];
  let round = 0;
  let pushed = true;
  while (pushed) {
    pushed = false;
    for (const bucket of orderedBuckets) {
      if (round < bucket.length) {
        result.push(bucket[round]);
        pushed = true;
      }
    }
    round++;
  }
  return result;
}

/**
 * 5b. GET /api/jobs/company-logo/:companyId
 * Streams binary company logos so GET /api/jobs never embeds multi-MB base64 strings.
 */
router.get('/company-logo/:companyId', async (req, res) => {
  try {
    const { companyId } = req.params;
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { logo: true }
    });

    const rawLogo = company?.logo;
    if (!rawLogo) {
      return res.status(404).end();
    }

    if (rawLogo.startsWith('data:')) {
      const markerIdx = rawLogo.indexOf(';base64,');
      if (markerIdx !== -1) {
        const mimeType = rawLogo.slice(5, markerIdx) || 'image/png';
        const base64Body = rawLogo.slice(markerIdx + 8);
        const buffer = Buffer.from(base64Body, 'base64');
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.status(200).send(buffer);
      }
    }

    if (rawLogo.startsWith('http://') || rawLogo.startsWith('https://')) {
      return res.redirect(302, rawLogo);
    }

    return res.status(404).end();
  } catch (error) {
    console.error('Error serving company logo:', error);
    return res.status(500).end();
  }
});

/**
 * 6. GET /api/jobs/:id/application-status
 * Live check from the database to see if this candidate applied for this job
 */
router.get('/:id/application-status', async (req, res) => {
  try {
    const rawId = req.params.id;
    const jobId = String(rawId || '').trim();
    const { userId, email } = req.query;

    const tokenUser = decodeOptionalAuthUser(req.headers.authorization);
    let user: any = null;
    if (tokenUser?.id) {
      user = await prisma.user.findUnique({ where: { id: tokenUser.id } });
    }
    if (!user && userId) {
      user = await prisma.user.findUnique({ where: { id: String(userId) } });
    }
    if (!user && (email || tokenUser?.email)) {
      const targetEmail = String(email || tokenUser?.email).toLowerCase().trim();
      user = await prisma.user.findUnique({ where: { email: targetEmail } });
    }

    if (!user) {
      return res.status(200).json({ applied: false, status: null });
    }

    const cp = await prisma.candidateProfile.findUnique({ where: { userId: user.id } });
    if (!cp) {
      return res.status(200).json({ applied: false, status: null });
    }

    // Check application by exact jobId or stripped prefix
    const application = await prisma.application.findFirst({
      where: {
        candidateId: cp.id,
        OR: [
          { jobId },
          { jobId: jobId.replace(/^jobvetta_/, '') },
          { jobId: `jobvetta_${jobId}` }
        ]
      }
    });

    if (application) {
      return res.status(200).json({
        applied: true,
        status: application.status,
        applicationId: application.id,
        appliedAt: application.createdAt
      });
    }

    return res.status(200).json({ applied: false, status: null });
  } catch (err) {
    return res.status(200).json({ applied: false, status: null });
  }
});

/**
 * 7. GET /api/jobs/:id
 * Fetch job details from database or verified partner catalog
 */
router.get('/:id', async (req, res) => {
  try {
    const rawId = req.params.id;
    const jobId = String(rawId || '').trim();

    if (jobId.startsWith('jobvetta_') || jobId.startsWith('jv_')) {
      const extJob = await jobvettaService.getJobById(jobId);
      if (extJob) {
        return res.status(200).json({
          ...extJob,
          source: 'Verified Partner'
        });
      }
    }

    // Query internal PostgreSQL database
    let job = await prisma.job.findUnique({
      where: { id: jobId },
      include: {
        company: true,
        category: true,
        skills: { include: { skill: true } }
      }
    }).catch(() => null);

    if (!job) {
      job = await prisma.job.findFirst({
        where: {
          OR: [
            { id: jobId },
            { id: jobId.replace(/^job_/, '') }
          ]
        },
        include: {
          company: true,
          category: true,
          skills: { include: { skill: true } }
        }
      }).catch(() => null);
    }

    if (!job) {
      const extFallback = await jobvettaService.getJobById(jobId);
      if (extFallback) {
        return res.status(200).json({
          ...extFallback,
          source: 'Verified Partner'
        });
      }
      return res.status(404).json({ message: 'Job not found' });
    }

    const isPartnerRow = job.id.startsWith('jobvetta_') || job.id.startsWith('jv_');
    return res.status(200).json({
      ...job,
      skills: normalizeJobSkills((job as any).skills),
      isExternal: isPartnerRow,
      source: isPartnerRow ? 'Verified Partner' : 'JOBBUFFER',
      externalUrl: isPartnerRow ? getVerifiedCareerUrl(job.company?.name, job.company?.website || undefined) : null
    });
  } catch (error) {
    console.error('Error fetching job details:', error);
    return res.status(500).json({ message: 'Error fetching job details' });
  }
});

router.post('/:id/apply', async (req, res) => {
  try {
    const rawId = req.params.id;
    const jobId = String(rawId || '').trim();

    const {
      userId,
      email,
      fullName,
      name,
      phone,
      location,
      currentLocation,
      workMode,
      workPreference,
      noticePeriod,
      expectedSalary,
      expectedCTC,
      skills,
      keyTechStack,
      experience,
      totalExperience,
      education,
      highestQualification,
      bio,
      summary,
      coverLetter,
      resumeUrl,
      resumeName
    } = req.body;

    // Resolve candidate user from JWT or body parameters
    const tokenUser = decodeOptionalAuthUser(req.headers.authorization);
    let user: any = null;
    if (tokenUser?.id) {
      user = await prisma.user.findUnique({ where: { id: tokenUser.id } });
    }
    if (!user && userId) {
      user = await prisma.user.findUnique({ where: { id: String(userId) } });
    }
    if (!user && (email || tokenUser?.email)) {
      const targetEmail = String(email || tokenUser?.email).toLowerCase().trim();
      user = await prisma.user.findUnique({ where: { email: targetEmail } });
    }

    // Check phone uniqueness before creating/updating to avoid constraint errors
    let safePhone: string | null = null;
    if (phone && phone !== 'N/A' && phone !== '9876543210') {
      try {
        const existingPhoneUser = await prisma.user.findUnique({ where: { phone: String(phone) } });
        if (!existingPhoneUser || existingPhoneUser.id === user?.id) {
          safePhone = String(phone);
        }
      } catch { }
    }

    // If an email was provided but no user exists yet with that email, create the candidate user for that email!
    if (!user && email) {
      const emailToUse = String(email).toLowerCase().trim();
      const nameToUse = fullName || name || 'Candidate User';
      user = await prisma.user.create({
        data: {
          email: emailToUse,
          name: nameToUse,
          phone: safePhone,
          passwordHash: '$2a$10$eO7oG2N4oR3zI5LwK1gQMeKzWfIuC6g9hY9yL9vX9w7a8b9c0d1e2',
          role: 'CANDIDATE'
        }
      });
    }

    if (!user) {
      return res.status(401).json({ message: 'Authenticated candidate identity is required to submit an application' });
    }

    // Update user basic details if provided
    const userUpdates: any = {};
    const candidateName = fullName || name;
    if (candidateName && candidateName !== 'Candidate User') {
      userUpdates.name = candidateName;
    }
    if (safePhone && user?.phone !== safePhone) {
      userUpdates.phone = safePhone;
    }
    if (Object.keys(userUpdates).length > 0 && user?.id) {
      try {
        user = await prisma.user.update({
          where: { id: user.id },
          data: userUpdates
        });
      } catch (uErr) {
        console.warn('User update notice:', uErr);
      }
    }

    // Find or create candidate profile
    let candidateProfile = await prisma.candidateProfile.findUnique({
      where: { userId: user.id },
      include: { skills: true, resumes: true }
    });

    if (!candidateProfile) {
      candidateProfile = await prisma.candidateProfile.create({
        data: { userId: user.id },
        include: { skills: true, resumes: true }
      });
    }

    // Check for duplicate application BEFORE processing to prevent double applications
    const existingApplication = await prisma.application.findFirst({
      where: {
        jobId,
        candidateId: candidateProfile.id
      }
    });

    if (existingApplication) {
      return res.status(200).json({
        success: true,
        alreadyApplied: true,
        message: 'You have already applied for this opening. The recruiter has your application.',
        application: existingApplication
      });
    }

    // ----------------------------------------------------
    // DAILY APPLICATION LIMIT CHECK (50 Free / 100 Pro)
    // ----------------------------------------------------
    const isPro = isCandidatePro(user.email) || isCandidatePro(user.id);
    const dailyLimit = isPro ? 100 : 50;

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const todayApplicationsCount = await prisma.application.count({
      where: {
        candidateId: candidateProfile.id,
        createdAt: { gte: startOfToday }
      }
    });

    if (todayApplicationsCount >= dailyLimit) {
      return res.status(429).json({
        success: false,
        error: 'DAILY_LIMIT_REACHED',
        limit: dailyLimit,
        count: todayApplicationsCount,
        isPro,
        message: isPro
          ? `Daily quota reached! You have submitted ${todayApplicationsCount} of ${dailyLimit} applications allowed today on JoBuffer Pro. Quota will reset tomorrow at midnight.`
          : `Daily limit reached! Free accounts can apply for up to 50 jobs per day (${todayApplicationsCount}/${dailyLimit} applied today). Upgrade to JoBuffer Pro to unlock 100 applications/day!`
      });
    }

    // Handle Jobvetta external job applications with permanent DB persistence
    if (jobId.startsWith('jobvetta_') || jobId.startsWith('jv_')) {
      const jvJob = await jobvettaService.getJobById(jobId);
      jobvettaService.logApplyRedirect(jobId, user.id);

      // Ensure company and recruiter exist so foreign keys in Job table are satisfied
      const companyName = jvJob?.company?.name || 'Partner Employer';
      let company = await prisma.company.findFirst({ where: { name: companyName } });
      if (!company) {
        company = await prisma.company.create({
          data: {
            name: companyName,
            headquarters: jvJob?.location || 'India',
            website: jvJob?.externalUrl || 'https://www.google.com'
          }
        });
      }

      let recUser = await prisma.user.findUnique({ where: { email: 'partner.recruiter@jobuffer.com' } });
      if (!recUser) {
        recUser = await prisma.user.create({
          data: {
            name: 'Hiring Partner',
            email: 'partner.recruiter@jobuffer.com',
            role: 'RECRUITER',
            passwordHash: '$2a$10$eO7oG2N4oR3zI5LwK1gQMeKzWfIuC6g9hY9yL9vX9w7a8b9c0d1e2'
          }
        });
      }
      let recruiter = await prisma.recruiterProfile.findUnique({ where: { userId: recUser.id } });
      if (!recruiter) {
        recruiter = await prisma.recruiterProfile.create({
          data: {
            userId: recUser.id,
            companyId: company.id
          }
        });
      }

      // Upsert Job in database so Application relation is 100% valid
      await prisma.job.upsert({
        where: { id: jobId },
        update: {},
        create: {
          id: jobId,
          title: jvJob?.title || 'Engineering Role',
          description: jvJob?.description || 'Job opening',
          responsibilities: jvJob?.responsibilities || 'Responsibilities',
          requirements: jvJob?.requirements || 'Requirements',
          location: jvJob?.location || 'India',
          workMode: jvJob?.workMode || 'Hybrid',
          jobType: jvJob?.jobType || 'Full-time',
          companyId: company.id,
          recruiterId: recruiter.id,
          status: 'PUBLISHED'
        }
      });

      // Upsert Application in database (attaching candidate's primary resume if uploaded)
      const extPrimaryResumeId = (candidateProfile as any).resumes?.[0]?.id || null;
      const app = await prisma.application.upsert({
        where: {
          jobId_candidateId: {
            jobId,
            candidateId: candidateProfile.id
          }
        },
        update: {
          status: 'APPLIED',
          ...(extPrimaryResumeId ? { resumeId: extPrimaryResumeId } : {})
        },
        create: {
          jobId,
          candidateId: candidateProfile.id,
          status: 'APPLIED',
          ...(extPrimaryResumeId ? { resumeId: extPrimaryResumeId } : {})
        }
      });

      const targetUrl = jvJob?.externalUrl || getVerifiedCareerUrl(companyName);

      await dispatchApplicationConfirmation(prisma, {
        jobId,
        user,
        fallbackTitle: jvJob?.title || 'Engineering Role',
        fallbackCompanyName: companyName,
        fallbackCompanyId: company.id
      });

      return res.status(200).json({
        success: true,
        isExternal: true,
        source: 'Verified Partner',
        externalUrl: targetUrl,
        redirectUrl: targetUrl,
        message: 'Application recorded and redirecting to official company career portal',
        application: app,
        job: jvJob ? { ...jvJob, source: 'Verified Partner' } : jvJob
      });
    }

    // Only persist candidate preference fields that were explicitly provided
    const finalLocation = location || currentLocation || candidateProfile.location || null;
    const finalWorkMode = workMode || workPreference || candidateProfile.workMode || null;
    const finalNotice = noticePeriod || candidateProfile.noticePeriod || null;
    const finalSalary = expectedSalary || expectedCTC || candidateProfile.expectedSalary || null;

    if (finalLocation !== candidateProfile.location || finalWorkMode !== candidateProfile.workMode || finalNotice !== candidateProfile.noticePeriod || finalSalary !== candidateProfile.expectedSalary) {
      candidateProfile = await prisma.candidateProfile.update({
        where: { id: candidateProfile.id },
        data: {
          location: finalLocation,
          workMode: finalWorkMode,
          noticePeriod: finalNotice,
          expectedSalary: finalSalary
        },
        include: { skills: true, resumes: true }
      });
    }

    // Process and associate explicitly supplied candidate skills
    let rawSkillsList: string[] = [];
    if (Array.isArray(skills)) {
      rawSkillsList = skills;
    } else if (typeof skills === 'string' && skills.trim()) {
      rawSkillsList = skills.split(',').map(s => s.trim()).filter(Boolean);
    } else if (typeof keyTechStack === 'string' && keyTechStack.trim()) {
      rawSkillsList = keyTechStack.split(',').map(s => s.trim()).filter(Boolean);
    }

    // Connect skills
    for (const skillName of rawSkillsList) {
      try {
        const sName = String(skillName).trim();
        if (!sName) continue;
        const skill = await prisma.skill.upsert({
          where: { name: sName },
          update: {},
          create: { name: sName }
        });
        await prisma.candidateProfile.update({
          where: { id: candidateProfile.id },
          data: {
            skills: {
              connect: { id: skill.id }
            }
          }
        });
      } catch (skillErr) {
        // Skill already connected or concurrent insert
      }
    }

    // Persist explicitly provided extended fields (experience, education, bio) without overriding Pro status
    const extExp = experience || totalExperience;
    const extBio = bio || summary || coverLetter;
    const extEdu = education || highestQualification;
    if (extExp || extBio || extEdu) {
      const existingExt = getCandidateExtendedDetails(user, rawSkillsList, finalNotice ?? undefined);
      const updatedExt = {
        ...existingExt,
        ...(extExp ? { experience: String(extExp).trim() } : {}),
        ...(extBio ? { bio: String(extBio).trim() } : {}),
        ...(extEdu ? { education: normalizeEducationRecords(extEdu) } : {}),
        manuallyEdited: true,
      };
      saveCandidateProfile(user.email, updatedExt);
      saveCandidateProfile(user.id, updatedExt);
    }

    // Check or create primary Resume only if candidate actually has/provided one
    let primaryResumeId = candidateProfile.resumes?.[0]?.id || null;
    if (!primaryResumeId && (resumeUrl || resumeName)) {
      const rName = resumeName ? decodeURIComponent(resumeName).replace(/%20/g, ' ') : 'Candidate_Resume.pdf';
      const rUrl = resumeUrl || `https://storage.jobuffer.in/resumes/${user.id}_resume.pdf`;
      try {
        const newResume = await prisma.resume.create({
          data: {
            candidateId: candidateProfile.id,
            fileName: rName,
            fileUrl: rUrl,
            isPrimary: true
          }
        });
        primaryResumeId = newResume.id;
      } catch (rErr) {
        console.warn('Resume creation notice:', rErr);
      }
    }

    // Upsert Application
    const app = await prisma.application.upsert({
      where: {
        jobId_candidateId: {
          jobId,
          candidateId: candidateProfile.id
        }
      },
      update: {
        status: 'APPLIED',
        ...(primaryResumeId ? { resumeId: primaryResumeId } : {})
      },
      create: {
        jobId,
        candidateId: candidateProfile.id,
        status: 'APPLIED',
        ...(primaryResumeId ? { resumeId: primaryResumeId } : {})
      }
    });

    // Create candidate in-app notification and dispatch confirmation email
    await dispatchApplicationConfirmation(prisma, { jobId, user });

    console.log(`[JOB APPLY] Job ${jobId} applied by candidate ${candidateProfile.id} (${user.name})`);
    return res.status(201).json({ message: 'Application submitted successfully', application: app });
  } catch (error) {
    console.error('Apply error:', error);
    return res.status(500).json({ message: 'Error applying for job' });
  }
});

export default router;
