import { Router } from 'express';
import { prisma } from '../server';
import multer from 'multer';
import jwt from 'jsonwebtoken';
import path from 'path';
import fs from 'fs';
import { jobvettaService, getCompanyLogo } from '../services/jobvettaService';
import { isCandidatePro } from '../utils/candidateProfileStore';
import { extractTextFromResumeBuffer, parseResumeText } from '../utils/resumeParser';

const router = Router();

// GET /api/v1/applications/my - Candidate applications for authenticated/specified candidate
router.get('/my', async (req, res) => {
  try {
    const { userId, email } = req.query;

    // Resolve user from Authorization header if present
    const authHeader = req.headers.authorization;
    let authUserId: string | null = null;
    let authEmail: string | null = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded: any = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET || 'secret');
        authUserId = decoded?.userId || decoded?.id || null;
        authEmail = decoded?.email || null;
      } catch {}
    }

    const targetUserId = userId ? String(userId) : authUserId;
    const targetEmail = email ? String(email).toLowerCase().trim() : (authEmail ? authEmail.toLowerCase().trim() : null);

    let candidateProfileId: string | null = null;
    if (targetUserId) {
      const cp = await prisma.candidateProfile.findUnique({ where: { userId: targetUserId } });
      if (cp) candidateProfileId = cp.id;
    }
    if (!candidateProfileId && targetEmail) {
      const u = await prisma.user.findUnique({ where: { email: targetEmail } });
      if (u) {
        const cp = await prisma.candidateProfile.findUnique({ where: { userId: u.id } });
        if (cp) candidateProfileId = cp.id;
      }
    }

    // Never return another candidate's private applications
    if (!candidateProfileId) {
      return res.status(200).json([]);
    }

    const applications = await prisma.application.findMany({
      where: { candidateId: candidateProfileId },
      include: {
        job: {
          include: {
            company: { select: { id: true, name: true, logo: true, headquarters: true } }
          }
        },
        resume: { select: { id: true, fileName: true, fileUrl: true } }
      },
      orderBy: { createdAt: 'desc' }
    });

    const formatted = applications.map(app => {
      const resumeUrl = app.resume?.fileUrl || null;
      const resumeFileName = app.resume?.fileName || null;
      return {
        id: app.id,
        jobId: app.jobId,
        title: app.job?.title || 'Position',
        company: app.job?.company?.name || 'Company',
        logo: getCompanyLogo(app.job?.company?.name, app.job?.company?.logo),
        location: app.job?.location || 'Chennai, India',
        salary: app.job?.salaryMin ? `₹${app.job.salaryMin.toLocaleString()}` : 'Competitive',
        status: app.status || 'APPLIED',
        appliedAt: app.createdAt,
        updatedAt: app.updatedAt,
        type: app.job?.jobType || 'Full-time',
        resumeUrl,
        resumeFileName
      };
    });
    return res.status(200).json(formatted);
  } catch (error) {
    return res.status(200).json([]);
  }
});

// GET /api/v1/applications/check - Check if specific job is already applied
router.get('/check', async (req, res) => {
  try {
    const { jobId, userId, email } = req.query;
    if (!jobId) {
      return res.status(400).json({ applied: false, message: 'jobId is required' });
    }

    const cleanJobId = String(jobId).trim();
    let user: any = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded: any = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET || 'secret');
        if (decoded?.userId || decoded?.id) {
          user = await prisma.user.findUnique({ where: { id: decoded.userId || decoded.id } });
        }
      } catch {}
    }

    if (!user && userId) {
      user = await prisma.user.findUnique({ where: { id: String(userId) } });
    }
    if (!user && email) {
      user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
    }

    if (!user) {
      return res.status(200).json({ applied: false, status: null });
    }

    const cp = await prisma.candidateProfile.findUnique({ where: { userId: user.id } });
    if (!cp) {
      return res.status(200).json({ applied: false, status: null });
    }

    const existing = await prisma.application.findFirst({
      where: {
        candidateId: cp.id,
        OR: [
          { jobId: cleanJobId },
          { jobId: cleanJobId.replace(/^jobvetta_/, '') },
          { jobId: `jobvetta_${cleanJobId}` }
        ]
      }
    });

    if (existing) {
      return res.status(200).json({
        applied: true,
        status: existing.status,
        applicationId: existing.id,
        appliedAt: existing.createdAt
      });
    }

    return res.status(200).json({ applied: false, status: null });
  } catch (err) {
    return res.status(200).json({ applied: false, status: null });
  }
});


// GET /api/v1/applications/summary
router.get('/summary', async (req, res) => {
  try {
    const { userId, email } = req.query;
    let candidateFilter: any = {};

    if (userId) {
      const cp = await prisma.candidateProfile.findUnique({ where: { userId: String(userId) } });
      if (cp) candidateFilter = { candidateId: cp.id };
    } else if (email) {
      const u = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
      if (u) {
        const cp = await prisma.candidateProfile.findUnique({ where: { userId: u.id } });
        if (cp) candidateFilter = { candidateId: cp.id };
      }
    }

    const totalApplied = await prisma.application.count({ where: candidateFilter });
    const shortlisted = await prisma.application.count({ 
      where: { 
        ...candidateFilter, 
        status: { in: ['SHORTLISTED', 'SCREENING'] } 
      } 
    });
    const interview = await prisma.application.count({ 
      where: { 
        ...candidateFilter, 
        status: 'INTERVIEW' 
      } 
    });
    const selected = await prisma.application.count({ 
      where: { 
        ...candidateFilter, 
        status: { in: ['SELECTED', 'HIRED'] } 
      } 
    });

    return res.status(200).json({
      applied: totalApplied,
      shortlisted,
      interview,
      selected
    });
  } catch (error) {
    console.error('Error in application summary:', error);
    return res.status(200).json({ applied: 0, shortlisted: 0, interview: 0, selected: 0 });
  }
});

// GET /api/v1/applications
router.get('/', async (req, res) => {
  try {
    const { userId, email } = req.query;

    const authHeader = req.headers.authorization;
    let authUserId: string | null = null;
    let authEmail: string | null = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded: any = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET || 'secret');
        authUserId = decoded?.userId || decoded?.id || null;
        authEmail = decoded?.email || null;
      } catch {}
    }

    const targetUserId = userId ? String(userId) : authUserId;
    const targetEmail = email ? String(email).toLowerCase().trim() : (authEmail ? authEmail.toLowerCase().trim() : null);

    let whereClause: any = {};
    if (targetUserId) {
      const cp = await prisma.candidateProfile.findUnique({ where: { userId: targetUserId } });
      if (cp) whereClause = { candidateId: cp.id };
    }
    if (Object.keys(whereClause).length === 0 && targetEmail) {
      const u = await prisma.user.findUnique({ where: { email: targetEmail } });
      if (u) {
        const cp = await prisma.candidateProfile.findUnique({ where: { userId: u.id } });
        if (cp) whereClause = { candidateId: cp.id };
      }
    }

    const applications = await prisma.application.findMany({
      where: whereClause,
      include: {
        job: {
          include: {
            company: { select: { id: true, name: true, logo: true, headquarters: true } }
          }
        },
        candidate: {
          include: {
            user: { select: { id: true, name: true, email: true, phone: true } }
          }
        },
        resume: { select: { id: true, fileName: true, fileUrl: true } }
      },
      orderBy: { createdAt: 'desc' }
    });

    const formatted = applications.map(app => {
      const resumeUrl = app.resume?.fileUrl || null;
      const resumeFileName = app.resume?.fileName || null;
      return {
        id: app.id,
        jobId: app.jobId,
        title: app.job?.title || 'Position',
        company: app.job?.company?.name || 'Company',
        logo: getCompanyLogo(app.job?.company?.name, app.job?.company?.logo),
        location: app.job?.location || 'Chennai, India',
        salary: app.job?.salaryMin ? `₹${app.job.salaryMin.toLocaleString()}` : 'Negotiable',
        status: app.status || 'APPLIED',
        appliedAt: app.createdAt,
        updatedAt: app.updatedAt,
        type: app.job?.jobType || 'Full-time',
        resumeUrl,
        resumeFileName
      };
    });

    return res.status(200).json(formatted);
  } catch (error) {
    console.error('Error fetching applications:', error);
    return res.status(200).json([]);
  }
});

// GET /api/v1/applications/:id - Detailed ATS Tracking
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    let application = await prisma.application.findUnique({
      where: { id },
      include: {
        job: {
          include: {
            company: true
          }
        },
        candidate: {
          include: {
            user: { select: { name: true, email: true, phone: true } }
          }
        }
      }
    }).catch(() => null);

    // If not found by primary application ID, check if id corresponds to a jobId
    if (!application && id) {
      application = await prisma.application.findFirst({
        where: { jobId: id },
        include: {
          job: {
            include: {
              company: true
            }
          },
          candidate: {
            include: {
              user: { select: { name: true, email: true, phone: true } }
            }
          }
        },
        orderBy: { createdAt: 'desc' }
      }).catch(() => null);
    }

    if (!application) {
      return res.status(404).json({ message: 'Application not found' });
    }

    const currentStatus = (application.status || 'APPLIED').toUpperCase();

    // Map ATS Stages
    const stagesOrder = ['APPLIED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'SELECTED'];
    let currentIdx = stagesOrder.indexOf(currentStatus);
    if (currentStatus === 'HIRED') currentIdx = 4;
    if (currentIdx === -1) currentIdx = 0;

    const timeline = [
      {
        stage: 'APPLIED',
        title: 'Application Submitted',
        description: 'Your application and profile were received by the recruiter.',
        date: application.createdAt,
        isCompleted: true,
        isCurrent: currentStatus === 'APPLIED'
      },
      {
        stage: 'SCREENING',
        title: 'Application Screening',
        description: 'Recruiter reviewed your resume and verified key skills.',
        date: currentIdx >= 1 ? application.updatedAt : null,
        isCompleted: currentIdx >= 1,
        isCurrent: currentStatus === 'SCREENING'
      },
      {
        stage: 'SHORTLISTED',
        title: 'Shortlisted for Interview',
        description: 'Your profile has been shortlisted by the hiring manager.',
        date: currentIdx >= 2 ? application.updatedAt : null,
        isCompleted: currentIdx >= 2,
        isCurrent: currentStatus === 'SHORTLISTED'
      },
      {
        stage: 'INTERVIEW',
        title: 'Interview Scheduled',
        description: 'Technical evaluation and video interview with the team.',
        date: currentIdx >= 3 ? application.updatedAt : null,
        isCompleted: currentIdx >= 3,
        isCurrent: currentStatus === 'INTERVIEW'
      },
      {
        stage: 'SELECTED',
        title: currentStatus === 'REJECTED' ? 'Not Selected' : 'Selected / Offer',
        description: currentStatus === 'REJECTED' 
          ? 'Hiring process concluded for this position.' 
          : 'Congratulations! Final selection offer released.',
        date: currentIdx >= 4 || currentStatus === 'REJECTED' ? application.updatedAt : null,
        isCompleted: currentIdx >= 4 || currentStatus === 'REJECTED',
        isCurrent: currentIdx >= 4 || currentStatus === 'REJECTED'
      }
    ];

    return res.status(200).json({
      success: true,
      application: {
        id: application.id,
        jobId: application.jobId,
        title: application.job?.title || 'Position',
        company: application.job?.company?.name || 'Company',
        logo: getCompanyLogo(application.job?.company?.name, application.job?.company?.logo),
        location: application.job?.location || 'Chennai',
        jobType: application.job?.jobType || 'Full-time',
        status: currentStatus,
        appliedAt: application.createdAt,
        updatedAt: application.updatedAt,
        timeline,
        currentStageIndex: currentIdx
      }
    });
  } catch (error) {
    console.error('Error fetching application detail:', error);
    return res.status(500).json({ message: 'Error fetching application tracking' });
  }
});

// POST /api/v1/applications and /api/applications
const upload = multer({ storage: multer.memoryStorage() });


// POST /api/v1/applications/parse-resume and /api/applications/parse-resume
router.post('/parse-resume', upload.any(), async (req, res) => {
  try {
    const uploadedFile: any = (req.files && Array.isArray(req.files) && req.files.length > 0) ? req.files[0] : (req as any).file;
    if (!uploadedFile) {
      return res.status(400).json({ success: false, message: 'No resume file uploaded' });
    }

    const originalName = String(uploadedFile.originalname || uploadedFile.name || 'Resume.pdf');
    const text = await extractTextFromResumeBuffer(uploadedFile.buffer, originalName);
    const parsed = parseResumeText(text);

    const eduFirst = parsed.education?.[0];
    const highestQualification = eduFirst
      ? [eduFirst.degree, eduFirst.institution, eduFirst.year].filter(Boolean).join(' • ')
      : '';

    const parsedResult = {
      fullName: parsed.name || '',
      email: parsed.email || '',
      phone: parsed.phone || '',
      headline: parsed.headline || '',
      highestQualification,
      education: parsed.education || [],
      totalExperience: parsed.experience || '',
      experience: parsed.experience || '',
      experienceList: parsed.experienceList || [],
      projects: parsed.projects || [],
      certifications: parsed.certifications || [],
      languages: parsed.languages || [],
      links: parsed.links || {},
      currentLocation: parsed.location || '',
      location: parsed.location || '',
      keyTechStack: parsed.skills || [],
      skills: parsed.skills || [],
      summary: parsed.bio || '',
      bio: parsed.bio || '',
      rawSkillString: (parsed.skills || []).join(', ')
    };

    return res.status(200).json({
      success: true,
      message: 'Resume parsed successfully',
      data: parsedResult
    });
  } catch (err) {
    console.error('Resume parsing API error:', err);
    return res.status(500).json({ success: false, message: 'Error processing resume file' });
  }
});

router.post('/', upload.any(), async (req, res) => {
  try {
    const {
      job,
      jobId: rawJobId,
      fullName,
      name,
      email,
      phone,
      totalExperience,
      experience,
      highestQualification,
      education,
      currentLocation,
      location,
      keyTechStack,
      skills,
      coverLetter,
      bio,
      noticePeriod,
      expectedCTC,
      expectedSalary,
      workMode,
      userId
    } = req.body;

    const jobId = String(job || rawJobId || '').trim();
    if (!jobId) {
      return res.status(400).json({ message: 'Job ID is required' });
    }

    // Resolve user from Authorization header or body
    let user: any = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded: any = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET || 'secret');
        if (decoded?.userId || decoded?.id) {
          user = await prisma.user.findUnique({ where: { id: decoded.userId || decoded.id } });
        }
      } catch {}
    }

    if (!user && userId) {
      user = await prisma.user.findUnique({ where: { id: String(userId) } });
    }
    if (!user && email) {
      user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
    }

    // Check phone uniqueness before creating/updating to avoid constraint errors
    let safePhone: string | null = null;
    if (phone && phone !== 'N/A' && phone !== '9876543210') {
      try {
        const existingPhoneUser = await prisma.user.findUnique({ where: { phone: String(phone) } });
        if (!existingPhoneUser || existingPhoneUser.id === user?.id) {
          safePhone = String(phone);
        }
      } catch {}
    }

    if (!user && email) {
      const emailToUse = String(email).toLowerCase().trim();
      user = await prisma.user.create({
        data: {
          email: emailToUse,
          name: fullName || name || 'Candidate User',
          phone: safePhone,
          passwordHash: '$2a$10$eO7oG2N4oR3zI5LwK1gQMeKzWfIuC6g9hY9yL9vX9w7a8b9c0d1e2',
          role: 'CANDIDATE'
        }
      });
    }

    if (!user && !userId && !email) {
      user = await prisma.user.findFirst({
        where: { role: 'CANDIDATE' },
        orderBy: { createdAt: 'desc' }
      });
    }

    // Update user basic details if provided
    const candidateName = fullName || name;
    if (candidateName && candidateName !== 'Candidate User') {
      try {
        await prisma.user.update({ where: { id: user.id }, data: { name: candidateName } });
      } catch (e) {}
    }
    if (safePhone && user?.phone !== safePhone) {
      try {
        await prisma.user.update({ where: { id: user.id }, data: { phone: safePhone } });
      } catch (e) {}
    }

    // Candidate profile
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

    // Prevent duplicate applications
    const existingApp = await prisma.application.findFirst({
      where: {
        jobId,
        candidateId: candidateProfile.id
      }
    });

    if (existingApp) {
      return res.status(200).json({
        success: true,
        alreadyApplied: true,
        message: 'You have already applied for this opening. The recruiter has your application.',
        application: existingApp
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

    const finalLoc = currentLocation || location || candidateProfile.location || null;
    const finalNotice = noticePeriod || candidateProfile.noticePeriod || null;
    const finalSalary = expectedCTC || expectedSalary || candidateProfile.expectedSalary || null;
    const finalWorkMode = workMode || candidateProfile.workMode || null;

    if (finalLoc !== candidateProfile.location || finalNotice !== candidateProfile.noticePeriod || finalSalary !== candidateProfile.expectedSalary || finalWorkMode !== candidateProfile.workMode) {
      candidateProfile = await prisma.candidateProfile.update({
        where: { id: candidateProfile.id },
        data: {
          location: finalLoc,
          noticePeriod: finalNotice,
          expectedSalary: finalSalary,
          workMode: finalWorkMode
        },
        include: { skills: true, resumes: true }
      });
    }

    // Handle Jobvetta external jobs: ensure Company and Job exist in DB
    let isExternal = false;
    let targetUrl = '';
    if (jobId.startsWith('jobvetta_') || jobId.startsWith('jv_')) {
      isExternal = true;
      const jvJob = await jobvettaService.getJobById(jobId);
      jobvettaService.logApplyRedirect(jobId, user.id);
      targetUrl = jvJob?.externalUrl || 'https://www.google.com/search?q=' + encodeURIComponent((jvJob?.title || 'Tech') + ' jobs');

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

      let recruiter = await prisma.recruiterProfile.findFirst();
      if (!recruiter) {
        let recUser = await prisma.user.findFirst({ where: { role: 'RECRUITER' } });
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
        recruiter = await prisma.recruiterProfile.create({
          data: {
            userId: recUser.id,
            companyId: company.id
          }
        });
      }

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
    }

    // Handle resume file upload & disk persistence
    const uploadsDir = path.join(__dirname, '../../uploads');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    let primaryResumeId = candidateProfile.resumes?.[0]?.id || null;
    const uploadedFile = (req.files as any[])?.[0];
    if (uploadedFile && uploadedFile.buffer) {
      try {
        const cleanName = decodeURIComponent(uploadedFile.originalname || '').replace(/%20/g, ' ') || 'Resume.pdf';
        const safeDiskName = `${user.id}_${Date.now()}_${cleanName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        const diskPath = path.join(uploadsDir, safeDiskName);
        fs.writeFileSync(diskPath, uploadedFile.buffer);

        const newResume = await prisma.resume.create({
          data: {
            candidateId: candidateProfile.id,
            fileName: cleanName,
            fileUrl: `/api/resumes/${safeDiskName}`,
            isPrimary: true
          }
        });
        primaryResumeId = newResume.id;
      } catch (fErr) {
        console.error('Error saving uploaded resume buffer:', fErr);
      }
    }

    // Create persistent application record in DB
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

    return res.status(201).json({
      success: true,
      message: 'Application submitted successfully',
      isExternal,
      redirectUrl: targetUrl || undefined,
      externalUrl: targetUrl || undefined,
      application: app
    });
  } catch (error) {
    console.error('Submit application error:', error);
    return res.status(500).json({ message: 'Error submitting application' });
  }
});

export default router;
