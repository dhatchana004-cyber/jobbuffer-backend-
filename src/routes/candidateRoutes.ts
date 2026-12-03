import { Router, Request, Response } from 'express';
import { prisma } from '../server';
import fs from 'fs';
import path from 'path';

const router = Router();

// In-memory / file-backed storage for Job Alerts
const ALERTS_FILE = path.join(__dirname, '../../.job-alerts.json');

const loadAlerts = (): any[] => {
  try {
    if (fs.existsSync(ALERTS_FILE)) {
      return JSON.parse(fs.readFileSync(ALERTS_FILE, 'utf-8'));
    }
  } catch (e) {}
  return [];
};

const saveAlerts = (alerts: any[]) => {
  try {
    fs.writeFileSync(ALERTS_FILE, JSON.stringify(alerts, null, 2), 'utf-8');
  } catch (e) {}
};

import multer from 'multer';
import {
  buildCandidateProfilePayload,
  calculateCandidateProfileCompletion,
  getCandidateExtendedDetails,
  isCandidatePro,
  normalizeEducationRecords,
  saveCandidateProfile,
  setCandidatePro
} from '../utils/candidateProfileStore';
import { findActiveVerifiedPayment } from './paymentRoutes';
import { getParsedResumeForCandidate, parseResumeText, extractTextFromResumeBuffer } from '../utils/resumeParser';
import { getCandidatePricingConfig } from '../services/subscriptionConfigService';
import { getCompanyLogo, getVerifiedCareerUrl } from '../services/jobvettaService';
import { decodeOptionalAuthUser } from '../middleware/auth';

const upload = multer({ storage: multer.memoryStorage() });

/**
 * Resolves the target candidate User record from Bearer JWT, explicit userId, or email.
 * Never falls back to an unrelated candidate account.
 */
const resolveTargetUser = async (
  req: Request,
  explicit?: { userId?: unknown; email?: unknown }
) => {
  const tokenUser = decodeOptionalAuthUser(req.headers.authorization);
  const rawUserId = explicit?.userId ?? req.query?.userId ?? req.body?.userId;
  const rawEmail = explicit?.email ?? req.query?.email ?? req.body?.email;

  if (tokenUser?.id) {
    const byTokenId = await prisma.user.findUnique({ where: { id: tokenUser.id } });
    if (byTokenId) return byTokenId;
  }
  if (tokenUser?.email) {
    const byTokenEmail = await prisma.user.findFirst({
      where: { email: { equals: String(tokenUser.email).trim(), mode: 'insensitive' } }
    });
    if (byTokenEmail) return byTokenEmail;
  }
  if (rawUserId && String(rawUserId).trim()) {
    const byId = await prisma.user.findUnique({ where: { id: String(rawUserId).trim() } });
    if (byId) return byId;
  }
  if (rawEmail && String(rawEmail).trim()) {
    const byEmail = await prisma.user.findFirst({
      where: { email: { equals: String(rawEmail).trim(), mode: 'insensitive' } }
    });
    if (byEmail) return byEmail;
  }
  return null;
};

const syncCandidateSkills = async (candidateProfileId: string, skillNames: string[], replaceExisting: boolean) => {
  const cleanNames = Array.from(new Set(skillNames.map(s => String(s).trim()).filter(Boolean)));
  const skillIds: { id: string }[] = [];
  for (const sName of cleanNames) {
    try {
      const skill = await prisma.skill.upsert({
        where: { name: sName },
        update: {},
        create: { name: sName }
      });
      skillIds.push({ id: skill.id });
    } catch {}
  }
  if (replaceExisting) {
    await prisma.candidateProfile.update({
      where: { id: candidateProfileId },
      data: { skills: { set: skillIds } }
    });
  } else if (skillIds.length > 0) {
    await prisma.candidateProfile.update({
      where: { id: candidateProfileId },
      data: { skills: { connect: skillIds } }
    });
  }
  return cleanNames;
};

// Public: GET /api/v1/candidates/pricing & /api/candidates/pricing
router.get('/pricing', (req: Request, res: Response) => {
  try {
    const config = getCandidatePricingConfig();
    return res.status(200).json(config);
  } catch (err: any) {
    return res.status(500).json({ message: 'Error retrieving candidate pricing' });
  }
});

// 1. GET /api/v1/candidates/profile - Fetch candidate profile with skills and resume
router.get('/profile', async (req: Request, res: Response) => {
  try {
    const user = await resolveTargetUser(req);
    if (!user) {
      return res.status(404).json({ message: 'Candidate user not found' });
    }

    let candidateProfile: any = await prisma.candidateProfile.findUnique({
      where: { userId: user.id },
      include: {
        resumes: { orderBy: { createdAt: 'desc' } },
        skills: true,
        applications: {
          include: {
            job: {
              include: {
                company: { select: { name: true, logo: true } }
              }
            }
          },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!candidateProfile) {
      candidateProfile = await prisma.candidateProfile.create({
        data: { userId: user.id },
        include: {
          resumes: true,
          skills: true,
          applications: true
        }
      });
    }

    let hasResume = !!(candidateProfile?.resumes && candidateProfile.resumes.length > 0);
    const uploadsDir = path.join(__dirname, '../../uploads');

    // Auto-discover resume ONLY when stored in uploads folder with the candidate's explicit user.id prefix
    if (!hasResume && fs.existsSync(uploadsDir) && user.id) {
      try {
        const files = fs.readdirSync(uploadsDir);
        const uidLower = user.id.toLowerCase();
        const matched = files.find(f => {
          const fl = f.toLowerCase();
          return fl.startsWith(uidLower) && (fl.endsWith('.pdf') || fl.endsWith('.docx') || fl.endsWith('.doc'));
        });
        if (matched) {
          const autoResume = await prisma.resume.create({
            data: {
              candidateId: candidateProfile.id,
              fileName: matched,
              fileUrl: `/api/resumes/${matched}`,
              isPrimary: true
            }
          });
          candidateProfile.resumes = [autoResume];
          hasResume = true;
        }
      } catch (err) {}
    }

    const primaryResume = hasResume ? candidateProfile.resumes[0] : null;
    let parsedResume: any = null;
    if (hasResume) {
      parsedResume = await getParsedResumeForCandidate(uploadsDir, user.id, primaryResume?.fileUrl || primaryResume?.fileName, user.name);
    }

    const profileData = buildCandidateProfilePayload(user, candidateProfile, parsedResume);

    return res.status(200).json({
      success: true,
      data: profileData,
      user: {
        id: profileData.id,
        name: profileData.name,
        email: profileData.email,
        phone: profileData.phone,
        role: profileData.role,
        profileCompletion: profileData.profileCompletion,
        isPro: profileData.isPro,
        subscriptionPlan: profileData.subscriptionPlan,
        proExpiresAt: profileData.proExpiresAt
      },
      profile: candidateProfile
    });
  } catch (error) {
    console.error('Error fetching candidate profile:', error);
    return res.status(500).json({ message: 'Error fetching profile' });
  }
});

// PUT /api/v1/candidates/profile & /api/users/profile - Update candidate profile details
router.put('/profile', upload.any(), async (req: Request, res: Response) => {
  try {
    const {
      userId,
      email,
      name,
      phone,
      headline,
      location,
      experience,
      education,
      experienceList,
      bio,
      skills,
      noticePeriod,
      expectedSalary,
      workMode,
      workPreference,
      projects,
      certifications,
      languages,
      links,
      isPro,
      subscriptionPlan
    } = req.body;

    let user = await resolveTargetUser(req, { userId, email });

    if (!user) {
      return res.status(404).json({ message: 'Candidate not found' });
    }

    // Update User record (safely check phone uniqueness before updating)
    const userUpdates: any = {};
    if (name !== undefined && String(name).trim()) userUpdates.name = String(name).trim();
    if (phone !== undefined && String(phone).trim() !== (user.phone || '')) {
      const cleanPhone = String(phone).trim() || null;
      if (cleanPhone) {
        const collision = await prisma.user.findFirst({ where: { phone: cleanPhone, id: { not: user.id } } });
        if (!collision) userUpdates.phone = cleanPhone;
      } else {
        userUpdates.phone = null;
      }
    }
    if (Object.keys(userUpdates).length > 0) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: userUpdates
      });
    }

    // Find or create CandidateProfile
    let candidateProfile = await prisma.candidateProfile.findUnique({
      where: { userId: user.id },
      include: { skills: true, resumes: { orderBy: { createdAt: 'desc' } } }
    });

    if (!candidateProfile) {
      candidateProfile = await prisma.candidateProfile.create({
        data: { userId: user.id },
        include: { skills: true, resumes: true }
      });
    }

    const effectiveWorkModeInput = workMode !== undefined ? workMode : workPreference;

    // Update profile fields
    candidateProfile = await prisma.candidateProfile.update({
      where: { id: candidateProfile.id },
      data: {
        location: location !== undefined ? (location || null) : candidateProfile.location,
        workMode: effectiveWorkModeInput !== undefined ? (effectiveWorkModeInput || null) : candidateProfile.workMode,
        noticePeriod: noticePeriod !== undefined ? (noticePeriod || null) : candidateProfile.noticePeriod,
        expectedSalary: expectedSalary !== undefined ? (expectedSalary || null) : candidateProfile.expectedSalary
      },
      include: { skills: true, resumes: { orderBy: { createdAt: 'desc' } } }
    });

    // Parse manual skills array/string if provided
    let rawSkillsList: string[] = [];
    const skillsProvided = skills !== undefined;
    if (Array.isArray(skills)) {
      rawSkillsList = skills.map(s => String(s).trim()).filter(Boolean);
    } else if (typeof skills === 'string') {
      rawSkillsList = skills.split(',').map(s => s.trim()).filter(Boolean);
    }

    if (skillsProvided) {
      await syncCandidateSkills(candidateProfile.id, rawSkillsList, true);
    }

    // Check if resume file was uploaded in request
    const uploadedFile = (req.files as any[])?.[0];
    let createdResume = null;
    let parsedResumeData: any = null;
    const existingExt = getCandidateExtendedDetails(user, candidateProfile.skills.map(s => s.name), candidateProfile.noticePeriod || undefined);

    if (uploadedFile && uploadedFile.buffer) {
      const cleanOriginalName = decodeURIComponent(uploadedFile.originalname || 'Resume.pdf').replace(/%20/g, ' ');
      const uploadsDir = path.join(__dirname, '../../uploads');
      if (!fs.existsSync(uploadsDir)) {
        fs.mkdirSync(uploadsDir, { recursive: true });
      }
      const safeDiskName = `${user.id}_${Date.now()}_${cleanOriginalName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      try {
        fs.writeFileSync(path.join(uploadsDir, safeDiskName), uploadedFile.buffer);
      } catch (e) {
        console.warn('Error writing uploaded resume to disk:', e);
      }

      await prisma.resume.updateMany({
        where: { candidateId: candidateProfile.id },
        data: { isPrimary: false }
      });

      createdResume = await prisma.resume.create({
        data: {
          candidateId: candidateProfile.id,
          fileName: cleanOriginalName,
          fileUrl: `/api/resumes/${safeDiskName}`,
          isPrimary: true
        }
      });

      // Extract text and parse resume immediately, then persist parsed details
      try {
        const rawText = await extractTextFromResumeBuffer(uploadedFile.buffer, cleanOriginalName);
        parsedResumeData = parseResumeText(rawText, user.name);

        if (parsedResumeData?.skills && parsedResumeData.skills.length > 0) {
          const combined = skillsProvided
            ? Array.from(new Set([...rawSkillsList, ...parsedResumeData.skills]))
            : parsedResumeData.skills;
          rawSkillsList = await syncCandidateSkills(candidateProfile.id, combined, true);
        }

        // Fill empty DB location/phone directly from parsed resume
        if (!candidateProfile.location && parsedResumeData?.location) {
          candidateProfile = await prisma.candidateProfile.update({
            where: { id: candidateProfile.id },
            data: { location: parsedResumeData.location },
            include: { skills: true, resumes: { orderBy: { createdAt: 'desc' } } }
          });
        }
        if (!user.phone && parsedResumeData?.phone) {
          const collision = await prisma.user.findFirst({ where: { phone: parsedResumeData.phone, id: { not: user.id } } });
          if (!collision) {
            user = await prisma.user.update({ where: { id: user.id }, data: { phone: parsedResumeData.phone } });
          }
        }

        // Persist parsed details into candidate profile store (preserving Pro status)
        const updatedExt = {
          ...existingExt,
          headline: parsedResumeData.headline || existingExt.headline || '',
          bio: parsedResumeData.bio || existingExt.bio || '',
          experience: parsedResumeData.experience || '',
          manuallyEdited: false,
          skillsModified: skillsProvided,
          education: parsedResumeData.education || [],
          experienceList: parsedResumeData.experienceList || [],
          projects: parsedResumeData.projects || [],
          certifications: parsedResumeData.certifications || [],
          languages: parsedResumeData.languages || [],
          links: parsedResumeData.links || {}
        };
        saveCandidateProfile(user.email, updatedExt);
        saveCandidateProfile(user.id, updatedExt);
      } catch (parseErr) {
        console.warn('Error parsing uploaded resume in PUT /profile:', parseErr);
      }
    } else if (
      headline !== undefined ||
      bio !== undefined ||
      experience !== undefined ||
      education !== undefined ||
      experienceList !== undefined ||
      projects !== undefined ||
      certifications !== undefined ||
      languages !== undefined ||
      links !== undefined ||
      skillsProvided
    ) {
      const normalizedEducation = education !== undefined ? normalizeEducationRecords(education) : existingExt.education;
      const hasManualProfileField =
        headline !== undefined ||
        bio !== undefined ||
        experience !== undefined ||
        education !== undefined ||
        experienceList !== undefined;

      // Persist manual edits cleanly (preserving existing Pro fields)
      const updatedExt = {
        ...existingExt,
        ...(headline !== undefined ? { headline: String(headline).trim() } : {}),
        ...(bio !== undefined ? { bio: String(bio).trim() } : {}),
        ...(experience !== undefined ? { experience: String(experience).trim() } : {}),
        ...(education !== undefined ? { education: normalizedEducation } : {}),
        ...(Array.isArray(experienceList) ? { experienceList } : {}),
        ...(Array.isArray(projects) ? { projects } : {}),
        ...(Array.isArray(certifications) ? { certifications } : {}),
        ...(Array.isArray(languages) ? { languages } : {}),
        ...(links && typeof links === 'object' ? { links } : {}),
        ...(hasManualProfileField ? { manuallyEdited: true } : {}),
        ...(skillsProvided ? { skillsModified: true } : {})
      };
      saveCandidateProfile(user.email, updatedExt);
      saveCandidateProfile(user.id, updatedExt);
    }

    if (isPro !== undefined) {
      const proBool = isPro === true || isPro === 'true';
      if (!proBool) {
        setCandidatePro(user.email, false, 'FREE');
        setCandidatePro(user.id, false, 'FREE');
      } else {
        const verifiedPayment = findActiveVerifiedPayment({ userId: user.id, email: user.email });
        if (verifiedPayment) {
          setCandidatePro(user.email, true, verifiedPayment.plan || subscriptionPlan || 'PRO_MONTHLY');
          setCandidatePro(user.id, true, verifiedPayment.plan || subscriptionPlan || 'PRO_MONTHLY');
        }
      }
    }

    // Refresh final DB state so returned skills & resumes match persisted records
    const finalProfile = await prisma.candidateProfile.findUnique({
      where: { id: candidateProfile.id },
      include: { skills: true, resumes: { orderBy: { createdAt: 'desc' } } }
    });
    if (finalProfile && createdResume && !finalProfile.resumes?.some(r => r.id === createdResume.id)) {
      finalProfile.resumes = [createdResume, ...(finalProfile.resumes || [])];
    }

    const payload = buildCandidateProfilePayload(user, finalProfile || candidateProfile, parsedResumeData);

    return res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      data: payload
    });
  } catch (error) {
    console.error('Update profile error:', error);
    return res.status(500).json({ message: 'Error updating profile' });
  }
});

// POST /api/v1/candidates/activate-pro - Activate JoBuffer Pro (requires verified payment)
router.post('/activate-pro', async (req: Request, res: Response) => {
  try {
    const { userId, email, plan = 'PRO_1_MONTH', durationDays, paymentId, orderId } = req.body;

    const user = await resolveTargetUser(req, { userId, email });
    if (!user) {
      return res.status(401).json({ message: 'Authenticated candidate account required to activate Pro' });
    }

    const verifiedPayment = findActiveVerifiedPayment({
      userId: user.id,
      email: user.email,
      paymentId: paymentId ? String(paymentId) : undefined,
      orderId: orderId ? String(orderId) : undefined,
    });

    if (!verifiedPayment) {
      return res.status(402).json({
        success: false,
        requiresPayment: true,
        message: 'Payment required before activating JoBuffer Pro. Please complete checkout first.'
      });
    }

    const effectivePlan = verifiedPayment.plan || plan;
    let calculatedDurationDays = Number(durationDays);
    if (!calculatedDurationDays || isNaN(calculatedDurationDays)) {
      if (effectivePlan === 'PRO_6_MONTH' || effectivePlan === '6_MONTH' || effectivePlan === 'PRO_ANNUAL') {
        calculatedDurationDays = 180;
      } else if (effectivePlan === 'PRO_3_MONTH' || effectivePlan === '3_MONTH') {
        calculatedDurationDays = 90;
      } else {
        calculatedDurationDays = 30;
      }
    }

    setCandidatePro(user.email, true, effectivePlan, calculatedDurationDays);
    setCandidatePro(user.id, true, effectivePlan, calculatedDurationDays);
    const updatedExt = getCandidateExtendedDetails(user);

    return res.status(200).json({
      success: true,
      message: `JoBuffer Pro (${calculatedDurationDays} days) activated successfully! All AI features & 100 applications/day unlocked.`,
      data: {
        isPro: true,
        subscriptionPlan: effectivePlan,
        durationDays: calculatedDurationDays,
        paymentId: verifiedPayment.paymentId,
        orderId: verifiedPayment.orderId,
        proExpiresAt: verifiedPayment.expiresAt || updatedExt.proExpiresAt || new Date(Date.now() + calculatedDurationDays * 86400000).toISOString()
      }
    });
  } catch (e) {
    return res.status(500).json({ message: 'Error activating Pro' });
  }
});

// 2. POST /api/v1/candidates/resume - Resume Upload & Intelligent Parsing
router.post('/resume', upload.any(), async (req: Request, res: Response) => {
  try {
    const { userId, email, fileName, fileUrl, rawText, parsedSkills, experience, education, location } = req.body;

    let user = null;
    if (userId) {
      user = await prisma.user.findUnique({ where: { id: String(userId) } });
    } else if (email) {
      user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
    }

    if (!user) {
      user = await prisma.user.findFirst({
        where: { role: 'CANDIDATE' },
        orderBy: { createdAt: 'desc' }
      });
    }

    if (!user) {
      return res.status(404).json({ message: 'Candidate user not found' });
    }

    let candidateProfile = await prisma.candidateProfile.findUnique({
      where: { userId: user.id }
    });

    if (!candidateProfile) {
      candidateProfile = await prisma.candidateProfile.create({
        data: { userId: user.id }
      });
    }

    const uploadedFile = (req.files as any[])?.[0] || (req as any).file;
    const cleanFileName = fileName
      ? decodeURIComponent(fileName).replace(/%20/g, ' ')
      : (uploadedFile?.originalname ? decodeURIComponent(uploadedFile.originalname).replace(/%20/g, ' ') : 'Resume.pdf');

    let extractedText = rawText ? String(rawText) : '';
    let savedFileUrl = fileUrl || '';
    if (uploadedFile && uploadedFile.buffer) {
      const uploadsDir = path.join(__dirname, '../../uploads');
      if (!fs.existsSync(uploadsDir)) {
        fs.mkdirSync(uploadsDir, { recursive: true });
      }
      const safeDiskName = `${user.id}_${Date.now()}_${cleanFileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      try {
        fs.writeFileSync(path.join(uploadsDir, safeDiskName), uploadedFile.buffer);
      } catch (e) {
        console.warn('Error saving file buffer:', e);
      }
      savedFileUrl = `/api/resumes/${safeDiskName}`;
      extractedText = await extractTextFromResumeBuffer(uploadedFile.buffer, cleanFileName);
    } else if (!savedFileUrl || savedFileUrl.includes('storage.jobbuffer.in')) {
      savedFileUrl = `/api/resumes/${encodeURIComponent(cleanFileName)}`;
    }

    const parsedResume = extractedText ? parseResumeText(extractedText, user.name) : null;
    const extractedSkills: string[] = (parsedResume?.skills && parsedResume.skills.length > 0)
      ? parsedResume.skills
      : (Array.isArray(parsedSkills) ? parsedSkills : []);

    const effectiveLoc = location || parsedResume?.location || candidateProfile.location || null;
    if (effectiveLoc !== candidateProfile.location) {
      await prisma.candidateProfile.update({
        where: { id: candidateProfile.id },
        data: { location: effectiveLoc }
      });
    }

    if (extractedSkills.length > 0) {
      await syncCandidateSkills(candidateProfile.id, extractedSkills, true);
    }

    await prisma.resume.updateMany({
      where: { candidateId: candidateProfile.id },
      data: { isPrimary: false }
    });

    const resume = await prisma.resume.create({
      data: {
        candidateId: candidateProfile.id,
        fileName: cleanFileName,
        fileUrl: savedFileUrl,
        isPrimary: true
      }
    });

    const existingExt = getCandidateExtendedDetails(user, extractedSkills, candidateProfile.noticePeriod || undefined);
    const updatedExt = {
      ...existingExt,
      headline: parsedResume?.headline || existingExt.headline || '',
      bio: parsedResume?.bio || existingExt.bio || '',
      experience: parsedResume?.experience || experience || '',
      manuallyEdited: false,
      education: parsedResume?.education || (education ? [{ degree: String(education), institution: '', year: '' }] : []),
      experienceList: parsedResume?.experienceList || [],
      projects: parsedResume?.projects || [],
      certifications: parsedResume?.certifications || [],
      languages: parsedResume?.languages || [],
      links: parsedResume?.links || {}
    };
    saveCandidateProfile(user.email, updatedExt);
    saveCandidateProfile(user.id, updatedExt);

    const parsedData = {
      name: user.name,
      email: user.email,
      phone: user.phone || parsedResume?.phone || '',
      headline: updatedExt.headline,
      experience: updatedExt.experience,
      education: updatedExt.education,
      experienceList: updatedExt.experienceList,
      projects: updatedExt.projects,
      certifications: updatedExt.certifications,
      languages: updatedExt.languages,
      links: updatedExt.links,
      location: effectiveLoc || '',
      skills: extractedSkills,
      summary: updatedExt.bio,
      bio: updatedExt.bio
    };

    const strength = calculateCandidateProfileCompletion({
      phone: parsedData.phone,
      headline: parsedData.headline,
      bio: parsedData.bio,
      location: parsedData.location,
      workMode: candidateProfile.workMode,
      noticePeriod: candidateProfile.noticePeriod,
      expectedSalary: candidateProfile.expectedSalary,
      skillsCount: extractedSkills.length,
      educationCount: updatedExt.education.length,
      experienceCount: updatedExt.experienceList.length,
      hasExperienceText: Boolean(parsedData.experience && String(parsedData.experience).trim()),
      hasResume: true
    });

    console.log(`[RESUME PARSED] Candidate ${user.name} uploaded ${resume.fileName} (${extractedSkills.length} skills)`);

    return res.status(201).json({
      success: true,
      message: 'Resume uploaded and parsed successfully!',
      resume,
      parsedData,
      profileCompletion: strength
    });
  } catch (error) {
    console.error('Error uploading/parsing resume:', error);
    return res.status(500).json({ message: 'Error uploading and parsing resume' });
  }
});

// 3. GET /api/v1/candidates/recommendations - AI Job Recommendations
router.get('/recommendations', async (req: Request, res: Response) => {
  try {
    const { userId, email } = req.query;

    // Fetch candidate skills
    let candidateSkills: string[] = ['python', 'postgresql', 'rest', 'api'];
    if (userId || email) {
      const user = await prisma.user.findFirst({
        where: { OR: [{ id: userId ? String(userId) : undefined }, { email: email ? String(email) : undefined }] },
        include: { candidateProfile: { include: { skills: true } } }
      });
      if (user?.candidateProfile?.skills?.length) {
        candidateSkills = user.candidateProfile.skills.map(s => s.name.toLowerCase());
      }
    }

    const allJobs = await prisma.job.findMany({
      where: {
        status: 'PUBLISHED'
      },
      include: {
        company: { select: { name: true, logo: true, headquarters: true } },
        category: { select: { name: true } }
      },
      orderBy: { createdAt: 'desc' }
    });

    // Score jobs by skill matching
    const scoredJobs = allJobs.map(job => {
      const jobDesc = `${job.title} ${job.description} ${job.requirements || ''}`.toLowerCase();
      let matchCount = 0;
      const matchedSkills: string[] = [];

      for (const skill of candidateSkills) {
        if (jobDesc.includes(skill)) {
          matchCount++;
          matchedSkills.push(skill.toUpperCase());
        }
      }

      // Calculate score between 75% and 98%
      const matchScore = Math.min(98, Math.max(78, Math.round(75 + (matchCount * 8))));

      return {
        ...job,
        matchScore,
        matchedSkills,
        matchReason: matchedSkills.length > 0 
          ? `Matches ${matchedSkills.slice(0, 3).join(', ')}`
          : 'Matches your experience & preferences'
      };
    });

    // Sort by highest match score
    scoredJobs.sort((a, b) => b.matchScore - a.matchScore);

    return res.status(200).json({
      success: true,
      jobs: scoredJobs
    });
  } catch (error) {
    console.error('Error fetching recommendations:', error);
    return res.status(500).json({ message: 'Error fetching recommendations' });
  }
});

// 4. Job Alerts: GET, POST, DELETE
router.get('/alerts', (req: Request, res: Response) => {
  const tokenUser = decodeOptionalAuthUser(req.headers.authorization);
  const resolvedUserId = req.query.userId ? String(req.query.userId) : tokenUser?.id;
  const alerts = loadAlerts();
  const userAlerts = resolvedUserId ? alerts.filter(a => a.userId === resolvedUserId) : [];
  return res.status(200).json(userAlerts);
});

router.post('/alerts', (req: Request, res: Response) => {
  const { userId, title, location, jobType, frequency } = req.body;
  const tokenUser = decodeOptionalAuthUser(req.headers.authorization);
  const resolvedUserId = userId ? String(userId) : tokenUser?.id;
  if (!title) {
    return res.status(400).json({ message: 'Alert title/role is required' });
  }
  if (!resolvedUserId) {
    return res.status(401).json({ message: 'Authenticated candidate required to create job alert' });
  }

  const alerts = loadAlerts();
  const newAlert = {
    id: `alert_${Date.now()}`,
    userId: resolvedUserId,
    title,
    location: location || 'Any Location',
    jobType: jobType || 'Full-time',
    frequency: frequency || 'Instant',
    enabled: true,
    createdAt: new Date().toISOString()
  };

  alerts.unshift(newAlert);
  saveAlerts(alerts);

  return res.status(201).json({
    success: true,
    message: 'Job alert created successfully',
    alert: newAlert
  });
});

router.delete('/alerts/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  let alerts = loadAlerts();
  alerts = alerts.filter(a => a.id !== id);
  saveAlerts(alerts);
  return res.status(200).json({ success: true, message: 'Job alert deleted' });
});

// ==========================================
// Candidate Notifications Endpoints
// ==========================================
const getCandidateNotificationsHandler = async (req: Request, res: Response) => {
  try {
    const user = await resolveTargetUser(req);
    if (!user) {
      return res.status(200).json({ notifications: [], unreadCount: 0, data: [] });
    }

    const notifications = await (prisma as any).notification.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' }
    });

    const unreadCount = notifications.filter((n: any) => !n.read).length;

    return res.status(200).json({
      success: true,
      notifications,
      unreadCount,
      data: notifications
    });
  } catch (error) {
    console.error('Error fetching candidate notifications:', error);
    return res.status(500).json({ message: 'Error fetching notifications' });
  }
};

const markNotificationReadHandler = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updated = await (prisma as any).notification.update({
      where: { id: String(id) },
      data: { read: true }
    });
    return res.status(200).json({ success: true, notification: updated });
  } catch (error) {
    return res.status(500).json({ message: 'Error marking notification read' });
  }
};

const markAllNotificationsReadHandler = async (req: Request, res: Response) => {
  try {
    const user = await resolveTargetUser(req);
    if (user) {
      await (prisma as any).notification.updateMany({
        where: { userId: user.id, read: false },
        data: { read: true }
      });
    }

    return res.status(200).json({ success: true, message: 'All notifications marked as read' });
  } catch (error) {
    return res.status(500).json({ message: 'Error marking all notifications as read' });
  }
};

const deleteNotificationHandler = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await (prisma as any).notification.delete({
      where: { id: String(id) }
    });
    return res.status(200).json({ success: true, message: 'Notification deleted' });
  } catch (error) {
    return res.status(500).json({ message: 'Error deleting notification' });
  }
};

// Mount handlers on /notifications and / (including mark-all-read alias for Candidate Web)
router.get('/notifications', getCandidateNotificationsHandler);
router.get('/', getCandidateNotificationsHandler);
router.patch('/notifications/:id/read', markNotificationReadHandler);
router.patch('/:id/read', markNotificationReadHandler);
router.post(['/notifications/read-all', '/notifications/mark-all-read'], markAllNotificationsReadHandler);
router.post(['/read-all', '/mark-all-read'], markAllNotificationsReadHandler);
router.delete('/notifications/:id', deleteNotificationHandler);
router.delete('/:id', deleteNotificationHandler);


// Candidate Messages / Conversations
router.get('/messages/conversations', async (req: Request, res: Response) => {
  try {
    const user = await resolveTargetUser(req);
    if (!user) {
      return res.status(200).json([]);
    }

    const conversations = await prisma.conversation.findMany({
      where: {
        participants: {
          some: { id: user.id }
        }
      },
      include: {
        participants: {
          select: { id: true, name: true, role: true, email: true }
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1
        }
      },
      orderBy: { updatedAt: 'desc' }
    });

    const formatted = conversations.map(c => {
      const otherUser = c.participants.find(p => p.id !== user.id) || c.participants[0];
      const lastMsg = c.messages[0];
      return {
        id: c.id,
        company: otherUser?.name || 'Recruiter',
        role: otherUser?.role === 'RECRUITER' ? 'Hiring Partner' : 'Recruitment Team',
        lastMessage: lastMsg?.content || 'Application conversation started',
        time: lastMsg ? new Date(lastMsg.createdAt).toLocaleDateString() : 'Recently',
        unread: lastMsg ? !lastMsg.read : false
      };
    });

    return res.status(200).json(formatted);
  } catch (err) {
    console.error('Error fetching candidate conversations:', err);
    return res.status(200).json([]);
  }
});

// Candidate Saved Jobs / Bookmarks APIs
router.get(['/saved-jobs', '/jobs/saved'], async (req: Request, res: Response) => {
  try {
    const user = await resolveTargetUser(req);
    if (!user) {
      return res.status(200).json({ savedJobIds: [], jobs: [] });
    }

    const cp = await prisma.candidateProfile.findUnique({ where: { userId: user.id } });
    if (!cp) {
      return res.status(200).json({ savedJobIds: [], jobs: [] });
    }

    const savedRecords = await prisma.savedJob.findMany({
      where: {
        candidateId: cp.id
      },
      include: {
        job: {
          include: {
            company: { select: { id: true, name: true, logo: true, headquarters: true, website: true } },
            category: true,
            skills: { include: { skill: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const savedJobIds = savedRecords.map(r => r.jobId);
    const jobs = savedRecords
      .map(r => r.job)
      .filter((j): j is NonNullable<typeof j> => Boolean(j))
      .map((j: any) => {
        const isPartnerRow = j.id.startsWith('jobvetta_') || j.id.startsWith('jv_');
        const resolvedLogo = getCompanyLogo(j.company?.name, j.company?.logo);
        return {
          ...j,
          logo: resolvedLogo,
          company: j.company ? { ...j.company, logo: resolvedLogo } : undefined,
          skills: Array.isArray(j.skills)
            ? j.skills.map((s: any) => (typeof s === 'string' ? s : s?.skill?.name || s?.name)).filter(Boolean)
            : [],
          isExternal: isPartnerRow,
          source: isPartnerRow ? 'Verified Partner' : 'JOBBUFFER',
          externalUrl: isPartnerRow ? getVerifiedCareerUrl(j.company?.name, j.company?.website || undefined) : null
        };
      });

    return res.status(200).json({ savedJobIds, jobs, count: savedJobIds.length });
  } catch (error) {
    console.error('Error fetching saved jobs:', error);
    return res.status(200).json({ savedJobIds: [], jobs: [] });
  }
});

router.post(['/saved-jobs/:jobId', '/jobs/saved/:jobId'], async (req: Request, res: Response) => {
  try {
    const rawJobId = req.params.jobId;
    const jobId = String(rawJobId || '').trim();
    const user = await resolveTargetUser(req);

    if (!user) {
      return res.status(401).json({ message: 'Unauthorized candidate' });
    }
    const targetUserId = user.id;

    let cp = await prisma.candidateProfile.findUnique({ where: { userId: targetUserId } });
    if (!cp) {
      cp = await prisma.candidateProfile.create({
        data: { userId: targetUserId }
      });
    }

    // Ensure Job exists in DB (even if Jobvetta external)
    const existingJob = await prisma.job.findUnique({ where: { id: jobId } });
    if (!existingJob) {
      let comp = await prisma.company.findFirst();
      if (!comp) {
        comp = await prisma.company.create({
          data: { name: 'Verified Partner', headquarters: 'India' }
        });
      }
      let rec = await prisma.recruiterProfile.findFirst();
      if (!rec) {
        const fallbackUser = (await prisma.user.findFirst({ where: { role: 'RECRUITER' } })) || (await prisma.user.findFirst());
        if (fallbackUser) {
          rec = await prisma.recruiterProfile.create({
            data: { userId: fallbackUser.id, companyId: comp.id }
          });
        }
      }
      if (!rec) {
        return res.status(400).json({ message: 'Unable to bookmark job without an active recruiter profile' });
      }
      await prisma.job.create({
        data: {
          id: jobId,
          title: 'Verified Job Opening',
          description: 'Job opening',
          responsibilities: 'Role responsibilities',
          requirements: 'Role requirements',
          location: 'Chennai, India',
          companyId: comp.id,
          recruiterId: rec.id,
          status: 'PUBLISHED'
        }
      });
    }

    // Check if already saved
    const existing = await prisma.savedJob.findUnique({
      where: {
        candidateId_jobId: {
          candidateId: cp.id,
          jobId
        }
      }
    });

    let saved = false;
    if (existing) {
      await prisma.savedJob.delete({
        where: {
          candidateId_jobId: {
            candidateId: cp.id,
            jobId
          }
        }
      });
      saved = false;
    } else {
      await prisma.savedJob.create({
        data: {
          candidateId: cp.id,
          jobId
        }
      });
      saved = true;
    }

    const currentSaved = await prisma.savedJob.findMany({
      where: { candidateId: cp.id },
      select: { jobId: true }
    });

    return res.status(200).json({
      success: true,
      saved,
      jobId,
      savedJobIds: currentSaved.map(s => s.jobId)
    });
  } catch (error) {
    console.error('Error toggling saved job:', error);
    return res.status(500).json({ message: 'Error toggling saved job' });
  }
});

export default router;
