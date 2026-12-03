import fs from 'fs';
import path from 'path';

export interface EducationRecord {
  degree: string;
  institution: string;
  year: string;
  grade?: string;
  field?: string;
  description?: string;
}

export interface ExperienceRecord {
  role: string;
  company: string;
  duration: string;
  location?: string;
  description?: string;
  skillsUsed?: string[];
}

export interface CandidateExtendedProfile {
  headline?: string;
  bio?: string;
  experience?: string;
  manuallyEdited?: boolean;
  skillsModified?: boolean;
  education: EducationRecord[];
  experienceList: ExperienceRecord[];
  certifications?: string[];
  projects?: Array<{ title: string; description: string; tech?: string; link?: string }>;
  languages?: string[];
  links?: { github?: string; linkedin?: string; portfolio?: string };
  isPro?: boolean;
  subscriptionPlan?: string;
  proExpiresAt?: string;
}

const STORE_PATH = path.join(__dirname, '../../.candidate-profiles.json');
const PAYMENT_HISTORY_PATH = path.join(__dirname, '../../.payment-history.json');

const hasVerifiedPaymentFor = (emailOrId?: string | null): boolean => {
  if (!emailOrId) return false;
  const key = String(emailOrId).toLowerCase().trim();
  if (!key) return false;
  try {
    if (!fs.existsSync(PAYMENT_HISTORY_PATH)) return false;
    const txs = JSON.parse(fs.readFileSync(PAYMENT_HISTORY_PATH, 'utf-8'));
    if (!Array.isArray(txs)) return false;
    const now = Date.now();
    return txs.some((tx: any) => {
      if (!tx || tx.status !== 'SUCCESS') return false;
      if (tx.expiresAt) {
        const exp = new Date(tx.expiresAt).getTime();
        if (Number.isFinite(exp) && exp <= now) return false;
      }
      const txEmail = tx.email ? String(tx.email).toLowerCase().trim() : '';
      const txUserId = tx.userId ? String(tx.userId).toLowerCase().trim() : '';
      return txEmail === key || txUserId === key;
    });
  } catch (e) {
    return false;
  }
};

// Empty default profiles - candidates start completely clean with no mock data
const DEFAULT_PROFILES: Record<string, CandidateExtendedProfile> = {};

export const loadCandidateStore = (): Record<string, CandidateExtendedProfile> => {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const data = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8'));
      return { ...DEFAULT_PROFILES, ...data };
    }
  } catch (e) {
    console.warn('Error reading candidate store:', e);
  }
  return { ...DEFAULT_PROFILES };
};

export const saveCandidateProfile = (key: string, profile: CandidateExtendedProfile) => {
  try {
    const store = loadCandidateStore();
    store[key.toLowerCase().trim()] = profile;
    fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf-8');
  } catch (e) {
    console.error('Error saving candidate profile:', e);
  }
};

export const deleteCandidateStoreRecords = (keys: Array<string | null | undefined>) => {
  try {
    const normalizedKeys = keys
      .filter((k): k is string => Boolean(k && String(k).trim()))
      .map((k) => String(k).toLowerCase().trim());
    if (normalizedKeys.length === 0) return;

    const store = loadCandidateStore();
    let changed = false;
    for (const k of normalizedKeys) {
      if (k in store) {
        delete store[k];
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf-8');
    }
  } catch (e) {
    console.error('Error deleting candidate store records:', e);
  }
};

export const isCandidatePro = (emailOrId?: string | null): boolean => {
  if (!emailOrId) return false;
  const store = loadCandidateStore();
  const key = emailOrId.toLowerCase().trim();
  const profile = store[key];
  // Explicitly downgraded/canceled users stay FREE until they pay again
  if (profile && profile.isPro === false) return false;
  // Require a verified, unexpired payment transaction in .payment-history.json
  if (!hasVerifiedPaymentFor(key)) return false;
  if (profile?.proExpiresAt) {
    return new Date(profile.proExpiresAt).getTime() > Date.now();
  }
  return true;
};

export const setCandidatePro = (emailOrId: string, isPro: boolean, plan: string = 'PRO_MONTHLY', durationDays: number = 30) => {
  if (!emailOrId) return;
  const key = emailOrId.toLowerCase().trim();
  const store = loadCandidateStore();
  const existing = store[key] || { education: [], experienceList: [] };
  const expiresAt = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
  store[key] = {
    ...existing,
    isPro,
    subscriptionPlan: isPro ? plan : 'FREE',
    proExpiresAt: isPro ? expiresAt : undefined
  };
  try {
    fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf-8');
  } catch (e) {
    console.error('Error writing Pro status to candidate store:', e);
  }
};

export const getCandidateExtendedDetails = (user: any, skills: string[] = [], notice?: string): CandidateExtendedProfile => {
  const store = loadCandidateStore();
  const emailKey = (user?.email || '').toLowerCase().trim();
  const idKey = (user?.id || '').toLowerCase().trim();

  const byEmail = emailKey ? store[emailKey] : undefined;
  const byId = idKey ? store[idKey] : undefined;
  const emailPaidPro = emailKey ? isCandidatePro(emailKey) : false;
  const idPaidPro = idKey ? isCandidatePro(idKey) : false;
  const activeProSource =
    (emailPaidPro ? byEmail : undefined) ||
    (idPaidPro ? byId : undefined);

  if (byEmail || byId) {
    const merged: CandidateExtendedProfile = {
      education: [],
      experienceList: [],
      ...(byId || {}),
      ...(byEmail || {}),
    };
    if (emailPaidPro || idPaidPro) {
      merged.isPro = true;
      merged.subscriptionPlan = activeProSource?.subscriptionPlan || 'PRO_MONTHLY';
      merged.proExpiresAt = activeProSource?.proExpiresAt;
    } else {
      merged.isPro = false;
      merged.subscriptionPlan = 'FREE';
      merged.proExpiresAt = undefined;
    }
    return merged;
  }

  // Pure clean profile for newly registered candidates - NO mock data
  return {
    headline: user?.headline || '',
    bio: user?.bio || '',
    experience: '',
    manuallyEdited: false,
    skillsModified: false,
    education: [],
    experienceList: [],
    certifications: [],
    projects: [],
    languages: [],
    links: {},
    isPro: isCandidatePro(emailKey) || isCandidatePro(idKey),
    subscriptionPlan: 'FREE',
    proExpiresAt: undefined
  };
};

/**
 * Normalizes education input from either structured array (Web) or display string (Mobile).
 */
export const normalizeEducationRecords = (input: unknown): EducationRecord[] => {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input
      .map((item: any) => {
        if (typeof item === 'string') {
          const clean = item.trim();
          return clean ? { degree: clean, institution: '', year: '' } : null;
        }
        if (item && typeof item === 'object') {
          const degree = String(item.degree || '').trim();
          const institution = String(item.institution || '').trim();
          const year = String(item.year || '').trim();
          if (!degree && !institution && !year) return null;
          return {
            degree,
            institution,
            year,
            ...(item.grade ? { grade: String(item.grade) } : {}),
            ...(item.field ? { field: String(item.field) } : {}),
            ...(item.description ? { description: String(item.description) } : {}),
          };
        }
        return null;
      })
      .filter((x): x is EducationRecord => x !== null);
  }
  if (typeof input === 'string') {
    const clean = input.trim();
    if (!clean || clean.toLowerCase() === 'not specified') return [];
    const parts = clean.split(/\s*[•|-]\s*/).map(s => s.trim()).filter(Boolean);
    return [{
      degree: parts[0] || clean,
      institution: parts[1] || '',
      year: parts[2] || '',
    }];
  }
  return [];
};

/**
 * Computes consistent 0-100 candidate profile strength across login, /auth/me, and /candidates/profile.
 */
export const calculateCandidateProfileCompletion = (p: {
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
  hasExperienceText?: boolean;
  hasResume: boolean;
}): number => {
  let strength = 20;
  if (p.phone) strength += 10;
  if (p.headline || p.bio) strength += 10;
  if (p.location || p.workMode || p.noticePeriod || p.expectedSalary) strength += 15;
  if (p.skillsCount > 0) strength += 15;
  if (p.educationCount > 0 || p.experienceCount > 0 || p.hasExperienceText) strength += 10;
  if (p.hasResume) strength += 20;
  return Math.min(100, strength);
};

/**
 * Builds one canonical candidate payload used by auth login/me and candidate profile endpoints
 * so Candidate Web and Candidate Mobile receive identical fields, Pro state, and completion score.
 */
export const buildCandidateProfilePayload = (
  user: any,
  candidateProfile: any,
  parsedResume?: any
) => {
  const resumes = candidateProfile?.resumes || [];
  const hasResume = resumes.length > 0;
  const primaryResume = hasResume
    ? (resumes.find((r: any) => r.isPrimary) || resumes[0])
    : null;
  const cleanResumeName = primaryResume?.fileName
    ? decodeURIComponent(String(primaryResume.fileName)).replace(/%20/g, ' ')
    : null;

  const skillNames: string[] = Array.isArray(candidateProfile?.skills)
    ? candidateProfile.skills.map((s: any) => (typeof s === 'string' ? s : s?.name)).filter(Boolean)
    : [];

  const extDetails = getCandidateExtendedDetails(user, skillNames, candidateProfile?.noticePeriod ?? undefined);
  const canUseExtended = Boolean(hasResume || extDetails.manuallyEdited);

  const effectiveSkills = (extDetails.skillsModified || skillNames.length > 0)
    ? skillNames
    : ((hasResume && parsedResume?.skills?.length > 0) ? parsedResume.skills : []);

  const effectiveExperience = (extDetails.manuallyEdited && extDetails.experience)
    ? extDetails.experience
    : (hasResume && parsedResume?.experience)
      ? parsedResume.experience
      : (extDetails.experience || candidateProfile?.experience || '');

  const effectiveEducation = (hasResume && parsedResume?.education?.length > 0 && !extDetails.manuallyEdited)
    ? parsedResume.education
    : (canUseExtended && extDetails.education?.length ? extDetails.education : []);

  const effectiveExperienceList = (hasResume && parsedResume?.experienceList?.length > 0 && !extDetails.manuallyEdited)
    ? parsedResume.experienceList
    : (canUseExtended && extDetails.experienceList?.length ? extDetails.experienceList : []);

  const effectiveHeadline = (extDetails.manuallyEdited && extDetails.headline)
    ? extDetails.headline
    : (hasResume && parsedResume?.headline)
      ? parsedResume.headline
      : (user?.headline || extDetails.headline || '');

  const effectiveBio = (extDetails.manuallyEdited && extDetails.bio)
    ? extDetails.bio
    : (hasResume && parsedResume?.bio)
      ? parsedResume.bio
      : (user?.bio || extDetails.bio || '');

  const effectiveProjects = (hasResume && parsedResume?.projects?.length > 0 && !extDetails.manuallyEdited)
    ? parsedResume.projects
    : (canUseExtended && extDetails.projects ? extDetails.projects : []);

  const effectiveCertifications = (hasResume && parsedResume && !extDetails.manuallyEdited)
    ? (parsedResume.certifications || [])
    : (canUseExtended && extDetails.certifications ? extDetails.certifications : []);

  const effectiveLanguages = (hasResume && parsedResume?.languages?.length > 0)
    ? parsedResume.languages
    : (canUseExtended && extDetails.languages ? extDetails.languages : []);

  const effectiveLinks = (hasResume && parsedResume?.links && Object.keys(parsedResume.links).length > 0)
    ? parsedResume.links
    : (canUseExtended && extDetails.links ? extDetails.links : {});

  const effectiveLocation = candidateProfile?.location || (hasResume && parsedResume?.location ? parsedResume.location : '') || '';
  const effectivePhone = user?.phone || (hasResume && parsedResume?.phone ? parsedResume.phone : '') || '';
  const workMode = candidateProfile?.workMode || '';

  const isPro = isCandidatePro(user?.email) || isCandidatePro(user?.id);
  const subscriptionPlan = isPro ? (extDetails.subscriptionPlan || 'PRO_MONTHLY') : 'FREE';
  const proExpiresAt = isPro ? (extDetails.proExpiresAt || null) : null;

  const profileCompletion = calculateCandidateProfileCompletion({
    phone: effectivePhone,
    headline: effectiveHeadline,
    bio: effectiveBio,
    location: effectiveLocation,
    workMode,
    noticePeriod: candidateProfile?.noticePeriod,
    expectedSalary: candidateProfile?.expectedSalary,
    skillsCount: effectiveSkills.length,
    educationCount: effectiveEducation.length,
    experienceCount: effectiveExperienceList.length,
    hasExperienceText: Boolean(effectiveExperience && String(effectiveExperience).trim()),
    hasResume,
  });

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: effectivePhone,
    role: user.role,
    status: user.status,
    profileImage: user.profileImage || null,
    location: effectiveLocation,
    workMode,
    workPreference: workMode,
    noticePeriod: candidateProfile?.noticePeriod || '',
    expectedSalary: candidateProfile?.expectedSalary || '',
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
    profileCompletion,
    isPro,
    subscriptionPlan,
    proExpiresAt,
  };
};
