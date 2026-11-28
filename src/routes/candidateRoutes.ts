import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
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
import { getCandidateExtendedDetails, isCandidatePro, saveCandidateProfile, setCandidatePro } from '../utils/candidateProfileStore';
import { getParsedResumeForCandidate, parseResumeText, extractTextFromResumeBuffer } from '../utils/resumeParser';
import { getCandidatePricingConfig } from '../services/subscriptionConfigService';

const upload = multer({ storage: multer.memoryStorage() });

const calculateProfileCompletion = (p: {
  phone?: string | null;
  headline?: string | null;
  bio?: string | null;
  location?: string | null;
  workMode?: string | null;
  noticePeriod?: string | null;
  expectedSalary?: string | null;
  skillsCount: number;
  educationCount: number;
  experienceCount: number;
  hasResume: boolean;
}) => {
  let strength = 20;
  if (p.phone) strength += 10;
  if (p.headline || p.bio) strength += 10;
  if (p.location || p.workMode || p.noticePeriod || p.expectedSalary) strength += 15;
  if (p.skillsCount > 0) strength += 15;
  if (p.educationCount > 0 || p.experienceCount > 0) strength += 10;
  if (p.hasResume) strength += 20;
  return Math.min(100, strength);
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
    const { userId, email } = req.query;

    let user = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.split(' ')[1];
        const decoded = jwt.decode(token) as any;
        if (decoded?.id) {
          user = await prisma.user.findUnique({ where: { id: String(decoded.id) } });
        } else if (decoded?.email) {
          user = await prisma.user.findUnique({ where: { email: String(decoded.email).toLowerCase().trim() } });
        }
      } catch (e) {}
    }

    if (!user && userId) {
      user = await prisma.user.findUnique({ where: { id: String(userId) } });
    } else if (!user && email) {
      user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
    }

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
    const cleanResumeName = primaryResume?.fileName ? decodeURIComponent(primaryResume.fileName) : null;
    const skillNames = candidateProfile.skills ? candidateProfile.skills.map((s: any) => s.name) : [];

    // Dynamically parse candidate resume from uploads directory if available
    let parsedResume: any = null;
    if (hasResume) {
      parsedResume = await getParsedResumeForCandidate(uploadsDir, user.id, primaryResume?.fileUrl || primaryResume?.fileName, user.name);
    }

    const extDetails = getCandidateExtendedDetails(user, skillNames, candidateProfile.noticePeriod);

    // ONLY populate extracted resume fields if a real resume exists and was parsed, OR saved manually by candidate
    const effectiveSkills = (extDetails.skillsModified || skillNames.length > 0)
      ? skillNames
      : ((hasResume && parsedResume?.skills && parsedResume.skills.length > 0) ? parsedResume.skills : []);

    const effectiveExperience = (hasResume && parsedResume?.experience)
      ? parsedResume.experience
      : (extDetails.experience || (candidateProfile as any).experience || '');

    const effectiveEducation = (hasResume && parsedResume?.education && parsedResume.education.length > 0)
      ? parsedResume.education
      : (hasResume && extDetails.education ? extDetails.education : []);

    const effectiveExperienceList = (hasResume && parsedResume?.experienceList && parsedResume.experienceList.length > 0)
      ? parsedResume.experienceList
      : (hasResume && extDetails.experienceList ? extDetails.experienceList : []);

    const effectiveHeadline = extDetails.manuallyEdited && extDetails.headline
      ? extDetails.headline
      : (hasResume && parsedResume?.headline)
        ? parsedResume.headline
        : ((user as any).headline || extDetails.headline || '');

    const effectiveBio = extDetails.manuallyEdited && extDetails.bio
      ? extDetails.bio
      : (hasResume && parsedResume?.bio)
        ? parsedResume.bio
        : ((user as any).bio || extDetails.bio || '');

    const effectiveProjects = (hasResume && parsedResume?.projects && parsedResume.projects.length > 0)
      ? parsedResume.projects
      : (hasResume && extDetails.projects ? extDetails.projects : []);

    const effectiveCertifications = (hasResume && parsedResume?.certifications && parsedResume.certifications.length > 0)
      ? parsedResume.certifications
      : (hasResume && extDetails.certifications ? extDetails.certifications : []);

    const effectiveLanguages = (hasResume && parsedResume?.languages && parsedResume.languages.length > 0)
      ? parsedResume.languages
      : (hasResume && extDetails.languages ? extDetails.languages : []);

    const effectiveLinks = (hasResume && parsedResume?.links && Object.keys(parsedResume.links).length > 0)
      ? parsedResume.links
      : (hasResume && extDetails.links ? extDetails.links : {});

    const effectiveLocation = candidateProfile.location || (hasResume && parsedResume?.location ? parsedResume.location : '') || '';
    const effectivePhone = user.phone || (hasResume && parsedResume?.phone ? parsedResume.phone : '') || '';

    const strength = calculateProfileCompletion({
      phone: effectivePhone,
      headline: effectiveHeadline,
      bio: effectiveBio,
      location: effectiveLocation,
      workMode: candidateProfile.workMode,
      noticePeriod: candidateProfile.noticePeriod,
      expectedSalary: candidateProfile.expectedSalary,
      skillsCount: effectiveSkills.length,
      educationCount: effectiveEducation.length,
      experienceCount: effectiveExperienceList.length,
      hasResume
    });

    const isPro = isCandidatePro(user.email) || isCandidatePro(user.id);
    const subscriptionPlan = extDetails.subscriptionPlan || (isPro ? 'PRO_MONTHLY' : 'FREE');
    const proExpiresAt = extDetails.proExpiresAt;

    const profileData = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: effectivePhone,
      role: user.role,
      location: effectiveLocation,
      workMode: candidateProfile.workMode || '',
      workPreference: candidateProfile.workMode || '',
      noticePeriod: candidateProfile.noticePeriod || '',
      expectedSalary: candidateProfile.expectedSalary || '',
      skills: effectiveSkills,
      experience: effectiveExperience,
      bio: effectiveBio,
      education: effectiveEducation,
      experienceList: effectiveExperienceList,
      certifications: effectiveCertifications,
      projects: effectiveProjects,
      languages: effectiveLanguages,
      links: effectiveLinks,
      headline: effectiveHeadline,
      resume: primaryResume?.fileUrl || null,
      resumeName: cleanResumeName,
      profileCompletion: strength,
      isPro,
      subscriptionPlan,
      proExpiresAt
    };

    return res.status(200).json({
      success: true,
      data: profileData,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        profileCompletion: strength,
        isPro,
        subscriptionPlan,
        proExpiresAt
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
      bio,
      skills,
      noticePeriod,
      expectedSalary,
      workMode,
      isPro,
      subscriptionPlan
    } = req.body;

    let user = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.split(' ')[1];
        const decoded = jwt.decode(token) as any;
        if (decoded?.id) {
          user = await prisma.user.findUnique({ where: { id: String(decoded.id) } });
        } else if (decoded?.email) {
          user = await prisma.user.findUnique({ where: { email: String(decoded.email).toLowerCase().trim() } });
        }
      } catch (e) {}
    }
    if (!user && userId) {
      user = await prisma.user.findUnique({ where: { id: String(userId) } });
    }
    if (!user && email) {
      user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
    }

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

    // Update profile fields
    candidateProfile = await prisma.candidateProfile.update({
      where: { id: candidateProfile.id },
      data: {
        location: location !== undefined ? (location || null) : candidateProfile.location,
        workMode: workMode !== undefined ? (workMode || null) : candidateProfile.workMode,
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
    } else if (headline !== undefined || bio !== undefined || experience !== undefined || skillsProvided) {
      // Persist manual edits cleanly
      const updatedExt = {
        ...existingExt,
        ...(headline !== undefined ? { headline: String(headline).trim() } : {}),
        ...(bio !== undefined ? { bio: String(bio).trim() } : {}),
        ...(experience !== undefined ? { experience: String(experience).trim() } : {}),
        ...(headline !== undefined || bio !== undefined || experience !== undefined ? { manuallyEdited: true } : {}),
        ...(skillsProvided ? { skillsModified: true } : {})
      };
      saveCandidateProfile(user.email, updatedExt);
      saveCandidateProfile(user.id, updatedExt);
    }

    if (isPro !== undefined) {
      const proBool = isPro === true || isPro === 'true';
      setCandidatePro(user.email, proBool, subscriptionPlan || 'PRO_MONTHLY');
      setCandidatePro(user.id, proBool, subscriptionPlan || 'PRO_MONTHLY');
    }

    // Refresh final DB state so returned skills & resumes match persisted records
    const finalProfile = await prisma.candidateProfile.findUnique({
      where: { id: candidateProfile.id },
      include: { skills: true, resumes: { orderBy: { createdAt: 'desc' } } }
    });
    const latestExt = getCandidateExtendedDetails(user, [], finalProfile?.noticePeriod || undefined);
    const latestResume = createdResume || finalProfile?.resumes?.[0] || null;
    const finalSkills = finalProfile?.skills?.map(s => s.name) || rawSkillsList;
    const finalIsPro = isCandidatePro(user.email) || isCandidatePro(user.id);
    const finalPlan = latestExt.subscriptionPlan || (finalIsPro ? 'PRO_MONTHLY' : 'FREE');

    const finalHeadline = parsedResumeData?.headline ?? (headline !== undefined ? String(headline).trim() : latestExt.headline || '');
    const finalBio = parsedResumeData?.bio ?? (bio !== undefined ? String(bio).trim() : latestExt.bio || '');
    const finalExp = parsedResumeData?.experience ?? (experience !== undefined ? String(experience).trim() : latestExt.experience || '');
    const finalEdu = parsedResumeData?.education ?? latestExt.education ?? [];
    const finalExpList = parsedResumeData?.experienceList ?? latestExt.experienceList ?? [];
    const finalProjects = parsedResumeData?.projects ?? latestExt.projects ?? [];
    const finalCerts = parsedResumeData?.certifications ?? latestExt.certifications ?? [];
    const finalLangs = parsedResumeData?.languages ?? latestExt.languages ?? [];
    const finalLinks = parsedResumeData?.links ?? latestExt.links ?? {};

    const finalStrength = calculateProfileCompletion({
      phone: user.phone,
      headline: finalHeadline,
      bio: finalBio,
      location: finalProfile?.location,
      workMode: finalProfile?.workMode,
      noticePeriod: finalProfile?.noticePeriod,
      expectedSalary: finalProfile?.expectedSalary,
      skillsCount: finalSkills.length,
      educationCount: finalEdu.length,
      experienceCount: finalExpList.length,
      hasResume: !!latestResume
    });

    return res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      data: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        role: user.role,
        location: finalProfile?.location || '',
        workMode: finalProfile?.workMode || '',
        workPreference: finalProfile?.workMode || '',
        noticePeriod: finalProfile?.noticePeriod || '',
        expectedSalary: finalProfile?.expectedSalary || '',
        skills: finalSkills,
        experience: finalExp,
        education: finalEdu,
        experienceList: finalExpList,
        projects: finalProjects,
        certifications: finalCerts,
        languages: finalLangs,
        links: finalLinks,
        headline: finalHeadline,
        bio: finalBio,
        resume: latestResume?.fileUrl || null,
        resumeName: latestResume?.fileName ? decodeURIComponent(latestResume.fileName) : null,
        profileCompletion: finalStrength,
        isPro: finalIsPro,
        subscriptionPlan: finalPlan,
        proExpiresAt: latestExt.proExpiresAt
      }
    });
  } catch (error) {
    console.error('Update profile error:', error);
    return res.status(500).json({ message: 'Error updating profile' });
  }
});

// POST /api/v1/candidates/activate-pro - Activate JoBuffer Pro (1 Month, 3 Months, 6 Months)
router.post('/activate-pro', async (req: Request, res: Response) => {
  try {
    const { userId, email, plan = 'PRO_1_MONTH', durationDays } = req.body;
    let calculatedDurationDays = Number(durationDays);
    if (!calculatedDurationDays || isNaN(calculatedDurationDays)) {
      if (plan === 'PRO_6_MONTH' || plan === '6_MONTH' || plan === 'PRO_ANNUAL') {
        calculatedDurationDays = 180;
      } else if (plan === 'PRO_3_MONTH' || plan === '3_MONTH') {
        calculatedDurationDays = 90;
      } else {
        calculatedDurationDays = 30;
      }
    }

    let user = null;
    if (userId) user = await prisma.user.findUnique({ where: { id: String(userId) } });
    if (!user && email) user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
    if (!user) {
      user = await prisma.user.findFirst({ where: { role: 'CANDIDATE' } });
    }
    if (user) {
      setCandidatePro(user.email, true, plan, calculatedDurationDays);
      setCandidatePro(user.id, true, plan, calculatedDurationDays);
    }
    return res.status(200).json({
      success: true,
      message: `JoBuffer Pro (${calculatedDurationDays} days) activated successfully! All AI features & 100 applications/day unlocked.`,
      data: {
        isPro: true,
        subscriptionPlan: plan,
        durationDays: calculatedDurationDays,
        proExpiresAt: new Date(Date.now() + calculatedDurationDays * 86400000).toISOString()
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

    const strength = calculateProfileCompletion({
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
      where: { status: 'PUBLISHED' },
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
  const { userId } = req.query;
  const alerts = loadAlerts();
  const userAlerts = userId ? alerts.filter(a => a.userId === String(userId)) : alerts;
  return res.status(200).json(userAlerts);
});

router.post('/alerts', (req: Request, res: Response) => {
  const { userId, title, location, jobType, frequency } = req.body;
  if (!title) {
    return res.status(400).json({ message: 'Alert title/role is required' });
  }

  const alerts = loadAlerts();
  const newAlert = {
    id: `alert_${Date.now()}`,
    userId: userId || 'default',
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
    const { userId, email } = req.query;
    let targetUserId = userId ? String(userId) : null;

    if (!targetUserId && email) {
      const u = await prisma.user.findUnique({
        where: { email: String(email).toLowerCase().trim() }
      });
      if (u) targetUserId = u.id;
    }

    if (!targetUserId) {
      const u = await prisma.user.findFirst({
        where: { role: 'CANDIDATE' },
        orderBy: { createdAt: 'desc' }
      });
      if (u) targetUserId = u.id;
    }

    if (!targetUserId) {
      return res.status(200).json({ notifications: [], unreadCount: 0, data: [] });
    }

    const notifications = await (prisma as any).notification.findMany({
      where: { userId: targetUserId },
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
    const { userId, email } = req.body;
    let targetUserId = userId;
    if (!targetUserId && email) {
      const u = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
      if (u) targetUserId = u.id;
    }
    if (!targetUserId) {
      const u = await prisma.user.findFirst({ where: { role: 'CANDIDATE' }, orderBy: { createdAt: 'desc' } });
      if (u) targetUserId = u.id;
    }

    if (targetUserId) {
      await (prisma as any).notification.updateMany({
        where: { userId: targetUserId, read: false },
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

// Mount handlers on both /notifications and /
router.get('/notifications', getCandidateNotificationsHandler);
router.get('/', getCandidateNotificationsHandler);
router.patch('/notifications/:id/read', markNotificationReadHandler);
router.patch('/:id/read', markNotificationReadHandler);
router.post('/notifications/read-all', markAllNotificationsReadHandler);
router.post('/read-all', markAllNotificationsReadHandler);
router.delete('/notifications/:id', deleteNotificationHandler);
router.delete('/:id', deleteNotificationHandler);


// Candidate Messages / Conversations
router.get('/messages/conversations', async (req: Request, res: Response) => {
  try {
    const { userId, email } = req.query;
    let targetUserId = userId ? String(userId) : null;
    if (!targetUserId && email) {
      const u = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
      if (u) targetUserId = u.id;
    }
    if (!targetUserId) {
      const u = await prisma.user.findFirst({ where: { role: 'CANDIDATE' }, orderBy: { createdAt: 'desc' } });
      if (u) targetUserId = u.id;
    }

    const conversations = await prisma.conversation.findMany({
      where: targetUserId ? {
        participants: {
          some: { id: targetUserId }
        }
      } : {},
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
      const otherUser = c.participants.find(p => p.id !== targetUserId) || c.participants[0];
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
    const { userId, email } = req.query;
    let targetUserId = userId ? String(userId) : null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded: any = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET || 'secret');
        if (decoded?.id || decoded?.userId) targetUserId = decoded.id || decoded.userId;
      } catch {}
    }
    if (!targetUserId && email) {
      const u = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
      if (u) targetUserId = u.id;
    }

    if (!targetUserId) {
      return res.status(200).json({ savedJobIds: [], jobs: [] });
    }

    const cp = await prisma.candidateProfile.findUnique({ where: { userId: targetUserId } });
    if (!cp) {
      return res.status(200).json({ savedJobIds: [], jobs: [] });
    }

    const savedRecords = await prisma.savedJob.findMany({
      where: { candidateId: cp.id },
      include: {
        job: {
          include: {
            company: { select: { id: true, name: true, logo: true, headquarters: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const savedJobIds = savedRecords.map(r => r.jobId);
    const jobs = savedRecords.map(r => r.job).filter(Boolean);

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
    const { userId, email } = req.body;

    let targetUserId = userId ? String(userId) : null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded: any = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET || 'secret');
        if (decoded?.id || decoded?.userId) targetUserId = decoded.id || decoded.userId;
      } catch {}
    }
    if (!targetUserId && email) {
      const u = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
      if (u) targetUserId = u.id;
    }

    if (!targetUserId) {
      return res.status(401).json({ message: 'Unauthorized candidate' });
    }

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
