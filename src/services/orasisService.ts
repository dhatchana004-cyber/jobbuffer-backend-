/**
 * Read-only S2S integration service for fetching Candidates, Jobs, and Applications
 * from the separate live ORASIS backend without storing or mutating native JoBuffer DB records.
 */

export interface OrasisFetchResult<T = any> {
  connected: boolean;
  source: 'ORASIS';
  readOnly: true;
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  error?: string;
  fetchedAt: string;
}

interface CacheBucket {
  expiresAt: number;
  payload: OrasisFetchResult<any>;
}

const CACHE_TTL_MS = 60 * 1000; // 1 minute short cache
const cache = new Map<string, CacheBucket>();

const getOrasisConfig = () => {
  const baseUrl = (process.env.ORASIS_API_URL || 'http://localhost:5002').replace(/\/+$/, '');
  const apiKey = (process.env.ORASIS_S2S_API_KEY || '').trim();
  return { baseUrl, apiKey };
};

const extractArrayPayload = (result: any): any[] => {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.data)) return result.data;
  if (Array.isArray(result?.items)) return result.items;
  if (Array.isArray(result?.candidates)) return result.candidates;
  if (Array.isArray(result?.jobs)) return result.jobs;
  if (Array.isArray(result?.applications)) return result.applications;
  return [];
};

const normalizeSkills = (rawSkills: unknown): string[] => {
  if (!rawSkills) return [];
  if (Array.isArray(rawSkills)) {
    return rawSkills
      .map((s: any) => (typeof s === 'string' ? s.trim() : String(s?.name || s?.skill?.name || '').trim()))
      .filter(Boolean);
  }
  if (typeof rawSkills === 'string') {
    return rawSkills.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
};

const normalizeCandidate = (raw: any, idx: number) => {
  const rawId = raw?.id ?? raw?._id ?? raw?.candidateId ?? idx + 1;
  const firstName = raw?.firstName || raw?.first_name || '';
  const lastName = raw?.lastName || raw?.last_name || '';
  const fullName =
    raw?.name ||
    raw?.fullName ||
    raw?.full_name ||
    [firstName, lastName].filter(Boolean).join(' ').trim() ||
    raw?.user?.name ||
    'ORASIS Candidate';

  return {
    id: `orasis_cand_${rawId}`,
    externalId: String(rawId),
    source: 'ORASIS' as const,
    readOnly: true as const,
    name: fullName,
    email: raw?.email || raw?.user?.email || 'N/A',
    phone: raw?.phone || raw?.mobile || raw?.user?.phone || 'N/A',
    location: raw?.location || raw?.city || raw?.currentLocation || 'Not Specified',
    headline: raw?.headline || raw?.title || raw?.designation || raw?.currentRole || 'Candidate',
    experience: raw?.experience || raw?.totalExperience || (raw?.experienceYears != null ? `${raw.experienceYears} yrs` : 'Not Specified'),
    skills: normalizeSkills(raw?.skills || raw?.skillSet || raw?.keySkills),
    resumeUrl: raw?.resumeUrl || raw?.resume_url || null,
    status: raw?.status || 'ACTIVE',
    createdAt: raw?.createdAt || raw?.created_at || null
  };
};

const normalizeJob = (raw: any, idx: number) => {
  const rawId = raw?.id ?? raw?._id ?? raw?.jobId ?? idx + 1;
  const companyName =
    typeof raw?.company === 'object'
      ? raw?.company?.name || raw?.department || 'ORASIS Employer'
      : raw?.company || raw?.companyName || raw?.department || 'ORASIS Employer';

  return {
    id: `orasis_job_${rawId}`,
    externalId: String(rawId),
    source: 'ORASIS' as const,
    readOnly: true as const,
    title: raw?.title || raw?.jobTitle || 'Untitled Position',
    company: companyName,
    location: raw?.location || raw?.city || 'India',
    jobType: raw?.jobType || raw?.employmentType || raw?.type || 'Full-time',
    workMode: raw?.workMode || raw?.work_mode || 'On-site',
    salary: raw?.salary || raw?.salaryRange || (raw?.salaryMin ? `₹${raw.salaryMin}` : 'Competitive'),
    status: raw?.status || 'PUBLISHED',
    applicationsCount: raw?.applicationsCount ?? raw?._count?.applications ?? 0,
    createdAt: raw?.createdAt || raw?.created_at || null
  };
};

const normalizeApplication = (raw: any, idx: number) => {
  const rawId = raw?.id ?? raw?._id ?? raw?.applicationId ?? idx + 1;
  return {
    id: `orasis_app_${rawId}`,
    externalId: String(rawId),
    source: 'ORASIS' as const,
    readOnly: true as const,
    candidateName: raw?.fullName || raw?.candidateName || raw?.candidate?.name || raw?.name || 'ORASIS Candidate',
    candidateEmail: raw?.candidateEmail || raw?.candidate?.email || raw?.email || raw?.currentLocation || 'N/A',
    jobTitle: raw?.jobTitle || raw?.job?.title || 'Position',
    company: raw?.companyName || raw?.job?.company?.name || raw?.job?.department || raw?.company || 'ORASIS Employer',
    status: raw?.status || 'APPLIED',
    appliedAt: raw?.appliedAt || raw?.createdAt || raw?.created_at || null
  };
};

async function fetchOrasisS2S<T>(
  resource: 'candidates' | 'jobs' | 'applications',
  normalizer: (item: any, idx: number) => T,
  options: { page?: number; limit?: number; search?: string; forceRefresh?: boolean } = {}
): Promise<OrasisFetchResult<T>> {
  const page = Math.max(1, Number(options.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));
  const search = (options.search || '').trim();

  const cacheKey = `${resource}:${page}:${limit}:${search.toLowerCase()}`;
  if (!options.forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }
  }

  const { baseUrl, apiKey } = getOrasisConfig();
  if (!apiKey) {
    return {
      connected: false,
      source: 'ORASIS',
      readOnly: true,
      data: [],
      pagination: { page, limit, total: 0, totalPages: 0 },
      error: 'ORASIS_S2S_API_KEY is not configured in backend environment.',
      fetchedAt: new Date().toISOString()
    };
  }

  const url = new URL(`${baseUrl}/api/s2s/v1/${resource}`);
  url.searchParams.set('page', String(page));
  url.searchParams.set('limit', String(limit));
  if (search) {
    url.searchParams.set('search', search);
  }

  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'X-API-Key': apiKey,
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(8000)
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return {
        connected: false,
        source: 'ORASIS',
        readOnly: true,
        data: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
        error: `ORASIS API returned HTTP ${response.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`,
        fetchedAt: new Date().toISOString()
      };
    }

    const result: any = await response.json();
    const rawItems = extractArrayPayload(result);
    const normalized = rawItems.map((item, idx) => normalizer(item, idx));

    const total =
      Number(result?.pagination?.total ?? result?.meta?.total ?? result?.total ?? normalized.length) || 0;
    const totalPages =
      Number(result?.pagination?.totalPages ?? result?.meta?.totalPages ?? Math.max(1, Math.ceil(total / limit))) || 1;

    const payload: OrasisFetchResult<T> = {
      connected: true,
      source: 'ORASIS',
      readOnly: true,
      data: normalized,
      pagination: { page, limit, total, totalPages },
      fetchedAt: new Date().toISOString()
    };

    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
    return payload;
  } catch (err: any) {
    return {
      connected: false,
      source: 'ORASIS',
      readOnly: true,
      data: [],
      pagination: { page, limit, total: 0, totalPages: 0 },
      error: err?.message || 'Unable to reach ORASIS S2S API',
      fetchedAt: new Date().toISOString()
    };
  }
}

export const orasisService = {
  getCandidates(options?: { page?: number; limit?: number; search?: string; forceRefresh?: boolean }) {
    return fetchOrasisS2S('candidates', normalizeCandidate, options);
  },
  getJobs(options?: { page?: number; limit?: number; search?: string; forceRefresh?: boolean }) {
    return fetchOrasisS2S('jobs', normalizeJob, options);
  },
  getApplications(options?: { page?: number; limit?: number; search?: string; forceRefresh?: boolean }) {
    return fetchOrasisS2S('applications', normalizeApplication, options);
  },
  async getOverview(forceRefresh = false) {
    const { baseUrl, apiKey } = getOrasisConfig();
    let statsPayload: any = null;
    if (apiKey) {
      try {
        const statsRes = await fetch(`${baseUrl}/api/s2s/v1/dashboard/stats`, {
          method: 'GET',
          headers: { 'X-API-Key': apiKey, 'Accept': 'application/json' },
          signal: AbortSignal.timeout(5000)
        });
        if (statsRes.ok) {
          statsPayload = await statsRes.json();
        }
      } catch {}
    }

    const [candidates, jobs, applications] = await Promise.all([
      this.getCandidates({ page: 1, limit: 50, forceRefresh }),
      this.getJobs({ page: 1, limit: 50, forceRefresh }),
      this.getApplications({ page: 1, limit: 50, forceRefresh })
    ]);
    const statsData = statsPayload?.data || statsPayload || {};
    return {
      apiUrl: baseUrl,
      connected: Boolean(statsPayload) || candidates.connected || jobs.connected || applications.connected,
      candidatesCount: Number(statsData?.totalCandidates ?? statsData?.candidates ?? (candidates.pagination.total || candidates.data.length)) || 0,
      jobsCount: Number(statsData?.totalJobs ?? statsData?.jobs ?? (jobs.pagination.total || jobs.data.length)) || 0,
      applicationsCount: Number(statsData?.totalApplications ?? statsData?.applications ?? (applications.pagination.total || applications.data.length)) || 0,
      errors: {
        candidates: candidates.error || null,
        jobs: jobs.error || null,
        applications: applications.error || null
      },
      fetchedAt: new Date().toISOString()
    };
  }
};
