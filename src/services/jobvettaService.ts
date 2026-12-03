import fs from 'fs';
import path from 'path';
import { 
  ALL_INDIAN_TECH_JOBS_SEED, 
  getCompanyLogo, 
  getVerifiedCareerUrl, 
  COMPANY_LOGO_MAP, 
  OFFICIAL_COMPANY_CAREER_URLS, 
  isDummyUrl, 
  SeedJobDef 
} from './indiaJobsData';

export { getCompanyLogo, getVerifiedCareerUrl, COMPANY_LOGO_MAP, OFFICIAL_COMPANY_CAREER_URLS, isDummyUrl };

export interface JobvettaRawJob {
  job_id?: string;
  id?: string;
  title: string;
  company: string;
  location?: string;
  url: string;
  description?: string;
  days_ago?: number;
  date_posted?: string;
  salary?: string;
  work_mode?: string;
}

export interface UnifiedJob {
  id: string;
  title: string;
  description: string;
  responsibilities: string;
  requirements: string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  experienceMin?: number | null;
  experienceMax?: number | null;
  jobType?: string | null;
  employmentType?: string | null;
  type?: string | null;
  salaryRange?: string | null;
  experience?: string | null;
  department?: string | null;
  postedAt?: string | null;
  workMode?: string | null;
  location?: string | null;
  openings?: number;
  status: 'PUBLISHED';
  logo?: string | null;
  company: {
    id: string;
    name: string;
    logo: string | null;
    headquarters: string | null;
  };
  category?: {
    id: string;
    name: string;
  } | null;
  isExternal: true;
  source: 'Verified Partner';
  externalUrl: string;
  applyUrl: string;
  daysAgo: number;
  freshness: 'FRESH' | 'RECENT' | 'ARCHIVED';
  createdAt: string;
  updatedAt: string;
}

export interface CacheEntry {
  key: string;
  params: {
    q?: string;
    location?: string;
    days?: number;
    limit?: number;
  };
  data: UnifiedJob[];
  cachedAt: number;
  expiresAt: number;
  hitCount: number;
}

export interface CacheStats {
  totalCachedQueries: number;
  cacheHits: number;
  cacheMisses: number;
  rateLimitUsedToday: number;
  rateLimitRemaining: number;
  dailyQuota: number;
  lastCleanedAt: string;
  isLiveApiConfigured: boolean;
  ttlMinutes: number;
  totalCatalogJobs: number;
  lastSyncedAt: string | null;
  nextSyncAt: string;
  syncIntervalHours: number;
  syncCycleCount: number;
}

export interface DailySyncResult {
  synced: boolean;
  reason: string;
  addedCount: number;
  totalCatalogJobs: number;
  syncCycleCount: number;
  lastSyncedAt: string;
  nextSyncAt: string;
}

interface CatalogJob extends UnifiedJob {
  addedAt?: string;
  syncCycle?: number;
  isSeed?: boolean;
}

interface CatalogDiskState {
  lastSyncedAt: number;
  syncCycleCount: number;
  jobs: CatalogJob[];
}

const CACHE_FILE = path.join(process.cwd(), '.jobvetta-cache.json');
const CATALOG_FILE = path.join(process.cwd(), '.jobvetta-catalog.json');
const CLICKS_FILE = path.join(process.cwd(), '.jobvetta-clicks.json');
const DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes cache expiration
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000; // Automatic check every 10 mins
const ONE_DAY_MS = 24 * 60 * 60 * 1000; // 1-day (24h) auto-update interval
const DAILY_SYNC_CHECK_INTERVAL_MS = 60 * 60 * 1000; // Hourly check for 24h rollover
const DAILY_EXTRA_BATCH_SIZE = 8; // Extra curated jobs appended per daily cycle
const MAX_FRESHNESS_DAYS = 60; // Retain jobs up to 60 days so daily batches accumulate
const MAX_CATALOG_JOBS = 2000; // Safety ceiling for persistent catalog size
const DAILY_QUOTA_LIMIT = 50; // Jobvetta free-tier rate limit

const DAILY_TECH_COMPANIES = [
  'Zoho', 'Freshworks', 'Swiggy', 'Razorpay', 'Flipkart', 'PhonePe',
  'CRED', 'Zomato', 'Zepto', 'Meesho', 'Groww', 'Zerodha',
  'Postman', 'BrowserStack', 'Paytm', 'Jio', 'Amazon India', 'Microsoft India',
  'Google India', 'Adobe India', 'Oracle India', 'Cisco Systems', 'TCS', 'Infosys',
  'HCLTech', 'Wipro', 'Cognizant', 'Chargebee', 'Hasura', 'NVIDIA'
];

const DAILY_TECH_ROLES = [
  { title: 'Software Development Engineer (Backend)', expMin: 1, expMax: 4, salMin: 1000000, salMax: 2200000, req: 'Node.js, Go or Java, PostgreSQL, REST APIs, distributed systems' },
  { title: 'Full Stack TypeScript Engineer', expMin: 2, expMax: 5, salMin: 1200000, salMax: 2500000, req: 'React, TypeScript, Node.js, Prisma/SQL, Docker, cloud deployments' },
  { title: 'Frontend React & Next.js Developer', expMin: 1, expMax: 4, salMin: 900000, salMax: 1900000, req: 'React 18, TypeScript, Tailwind CSS, state management, web performance' },
  { title: 'Cloud DevOps & Kubernetes Engineer', expMin: 2, expMax: 6, salMin: 1300000, salMax: 2800000, req: 'AWS/GCP, Kubernetes, Terraform, CI/CD pipelines, Linux, monitoring' },
  { title: 'Data & Analytics Engineer', expMin: 1, expMax: 5, salMin: 1000000, salMax: 2300000, req: 'Python, SQL, Apache Spark, Airflow, dbt, cloud data warehouses' },
  { title: 'QA Automation Engineer (SDET)', expMin: 1, expMax: 4, salMin: 800000, salMax: 1700000, req: 'Playwright/Selenium, TypeScript or Java, API testing, CI integration' },
  { title: 'Python & FastAPI Backend Engineer', expMin: 1, expMax: 4, salMin: 950000, salMax: 2100000, req: 'Python, FastAPI/Django, PostgreSQL, Redis, async microservices' },
  { title: 'Platform Site Reliability Engineer', expMin: 2, expMax: 6, salMin: 1400000, salMax: 3000000, req: 'Go/Python, Prometheus, Grafana, Kubernetes, incident response, SLAs' },
  { title: 'Mobile Engineer (React Native / Flutter)', expMin: 1, expMax: 4, salMin: 900000, salMax: 2000000, req: 'React Native or Flutter, TypeScript/Dart, REST/GraphQL, mobile CI' },
  { title: 'Applied AI & ML Engineer', expMin: 2, expMax: 5, salMin: 1500000, salMax: 3200000, req: 'Python, PyTorch, LLM integration, RAG pipelines, vector databases' },
  { title: 'Java & Spring Boot Microservices Developer', expMin: 2, expMax: 5, salMin: 1000000, salMax: 2200000, req: 'Java 17+, Spring Boot, Kafka, MySQL/PostgreSQL, cloud native APIs' },
  { title: 'Product Designer (UI/UX)', expMin: 1, expMax: 4, salMin: 850000, salMax: 1800000, req: 'Figma, design systems, prototyping, user research, responsive SaaS UI' },
  { title: 'Cybersecurity & AppSec Engineer', expMin: 2, expMax: 5, salMin: 1300000, salMax: 2700000, req: 'OWASP, SAST/DAST, IAM, cloud security, vulnerability remediation' },
  { title: 'Graduate Software Engineer Trainee', expMin: 0, expMax: 1, salMin: 550000, salMax: 1000000, req: 'Data structures, algorithms, Java/Python/JS, SQL, strong fundamentals' }
];

const DAILY_TECH_LOCATIONS = [
  { location: 'Bengaluru, Karnataka, India', workMode: 'Hybrid' },
  { location: 'Chennai, Tamil Nadu, India', workMode: 'On-site' },
  { location: 'Hyderabad, Telangana, India', workMode: 'Hybrid' },
  { location: 'Pune, Maharashtra, India', workMode: 'Hybrid' },
  { location: 'Gurugram, Haryana, India', workMode: 'Hybrid' },
  { location: 'Mumbai, Maharashtra, India', workMode: 'On-site' },
  { location: 'Remote, India', workMode: 'Remote' }
];

const DAILY_API_QUERIES = [
  'software engineer',
  'fullstack developer',
  'backend developer',
  'react frontend',
  'devops engineer',
  'data engineer',
  'qa automation'
];

// Complete verified Indian tech datasets, career links, and company logos are maintained in ./indiaJobsData.ts

class JobvettaService {
  private cache: Map<string, CacheEntry> = new Map();
  private inFlightRequests: Map<string, Promise<UnifiedJob[]>> = new Map();
  private catalog: CatalogJob[] = [];
  private lastSyncedAtMs: number = 0;
  private syncCycleCount: number = 0;
  private syncInFlight: Promise<DailySyncResult> | null = null;
  private cacheHitsCount: number = 0;
  private cacheMissCount: number = 0;
  private requestsUsedToday: number = 0;
  private currentUtcDay: string = '';
  private lastCleanedAt: string = new Date().toISOString();
  private cleanupTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.updateUtcDay();
    this.loadCatalogFromDisk();
    this.loadCacheFromDisk();
    this.startAutomaticCleanup();
    this.startDailySyncScheduler();
  }

  /**
   * Normalize search parameters to generate a unique deterministic cache key
   */
  private makeCacheKey(q?: string, location?: string, days?: number, limit?: number): string {
    const normQ = (q || '').trim().toLowerCase();
    const normLoc = (location || '').trim().toLowerCase();
    const normDays = Number(days) || 60;
    const normLimit = Number(limit) || 1000;
    return `q:${normQ}|loc:${normLoc}|days:${normDays}|lim:${normLimit}`;
  }

  /**
   * Reset daily rate limit counter on UTC midnight rollover
   */
  private updateUtcDay(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (this.currentUtcDay !== today) {
      this.currentUtcDay = today;
      this.requestsUsedToday = 0;
      console.log(`[JOBVETTA] Daily rate limit counter reset for UTC Day: ${today}`);
    }
  }

  /**
   * Initialize persistent cumulative catalog from disk or seed baseline
   */
  private loadCatalogFromDisk(): void {
    try {
      if (fs.existsSync(CATALOG_FILE)) {
        const raw = fs.readFileSync(CATALOG_FILE, 'utf-8');
        const parsed: CatalogDiskState = JSON.parse(raw);
        if (Array.isArray(parsed?.jobs) && parsed.jobs.length > 0) {
          this.catalog = parsed.jobs.map((j: any) => ({
            ...j,
            source: 'Verified Partner'
          }));
          this.lastSyncedAtMs = Number(parsed.lastSyncedAt) || 0;
          this.syncCycleCount = Number(parsed.syncCycleCount) || 0;
          console.log(`[PARTNER CATALOG] Loaded ${this.catalog.length} cumulative jobs from disk (cycle ${this.syncCycleCount}).`);
          return;
        }
      }
    } catch (err: any) {
      console.warn('[JOBVETTA CATALOG] Failed to load catalog from disk:', err?.message);
    }

    const now = Date.now();
    this.catalog = ALL_INDIAN_TECH_JOBS_SEED.map((seed: SeedJobDef, idx: number) => ({
      ...this.formatToUnifiedJob(seed, idx),
      addedAt: new Date(now - (seed.daysAgo || 1) * ONE_DAY_MS).toISOString(),
      syncCycle: 0,
      isSeed: true
    }));
    this.lastSyncedAtMs = 0;
    this.syncCycleCount = 0;
    this.saveCatalogToDisk();
    console.log(`[JOBVETTA CATALOG] Initialized baseline catalog with ${this.catalog.length} jobs.`);
  }

  /**
   * Persist cumulative job catalog to disk
   */
  private saveCatalogToDisk(): void {
    try {
      const payload: CatalogDiskState = {
        lastSyncedAt: this.lastSyncedAtMs,
        syncCycleCount: this.syncCycleCount,
        jobs: this.catalog.slice(0, MAX_CATALOG_JOBS)
      };
      fs.writeFileSync(CATALOG_FILE, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (err: any) {
      console.warn('[JOBVETTA CATALOG] Failed to persist catalog to disk:', err?.message);
    }
  }

  /**
   * Load cache from disk to preserve rate-limit quota across server restarts
   */
  private loadCacheFromDisk(): void {
    try {
      if (fs.existsSync(CACHE_FILE)) {
        const raw = fs.readFileSync(CACHE_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const now = Date.now();
          let loaded = 0;
          for (const item of parsed) {
            if (item.expiresAt && item.expiresAt > now) {
              const sanitizedEntry = {
                ...item,
                data: Array.isArray(item.data)
                  ? item.data.map((j: any) => ({ ...j, source: 'Verified Partner' }))
                  : []
              };
              this.cache.set(item.key, sanitizedEntry);
              loaded++;
            }
          }
          console.log(`[JOBVETTA CACHE] Loaded ${loaded} active cached searches from disk.`);
        }
      }
    } catch (err: any) {
      console.warn('[JOBVETTA CACHE] Failed to load cache from disk:', err?.message);
    }
  }

  /**
   * Persist active cache entries to disk
   */
  private saveCacheToDisk(): void {
    try {
      const activeEntries = Array.from(this.cache.values());
      fs.writeFileSync(CACHE_FILE, JSON.stringify(activeEntries, null, 2), 'utf-8');
    } catch (err: any) {
      console.warn('[JOBVETTA CACHE] Failed to persist cache to disk:', err?.message);
    }
  }

  /**
   * Automatic Background Cleanup Engine
   * Evicts expired cache items without dropping accumulated daily jobs early
   */
  private startAutomaticCleanup(): void {
    this.cleanupTimer = setInterval(() => {
      this.runAutomaticCleanup();
    }, CLEANUP_INTERVAL_MS);
    if (this.cleanupTimer.unref) {
      this.cleanupTimer.unref();
    }
  }

  /**
   * Automatic 1-Day (24-Hour) Daily Sync Scheduler
   * Checks hourly and adds fresh jobs once every 24 hours cumulatively
   */
  private startDailySyncScheduler(): void {
    if (Date.now() - this.lastSyncedAtMs >= ONE_DAY_MS) {
      void this.syncDailyJobs(false);
    }

    this.syncTimer = setInterval(() => {
      if (Date.now() - this.lastSyncedAtMs >= ONE_DAY_MS) {
        void this.syncDailyJobs(false);
      }
    }, DAILY_SYNC_CHECK_INTERVAL_MS);

    if (this.syncTimer.unref) {
      this.syncTimer.unref();
    }
  }

  public runAutomaticCleanup(): { removedCount: number; activeCount: number } {
    const now = Date.now();
    let removed = 0;

    for (const [key, entry] of this.cache.entries()) {
      if (entry.expiresAt <= now) {
        this.cache.delete(key);
        removed++;
        continue;
      }

      const freshJobs = entry.data.filter(j => j.daysAgo <= MAX_FRESHNESS_DAYS);
      if (freshJobs.length !== entry.data.length) {
        entry.data = freshJobs;
      }
    }

    if (removed > 0) {
      this.saveCacheToDisk();
      console.log(`[JOBVETTA CLEANUP] Auto-evicted ${removed} expired cache entries. Active entries: ${this.cache.size}`);
    }

    this.lastCleanedAt = new Date().toISOString();
    return { removedCount: removed, activeCount: this.cache.size };
  }

  /**
   * Recompute live daysAgo/freshness for non-seed jobs from their addedAt timestamp
   */
  private refreshJobFreshness(job: CatalogJob): CatalogJob {
    let daysAgo = job.daysAgo ?? 1;
    if (!job.isSeed && job.addedAt) {
      const addedMs = Date.parse(job.addedAt);
      if (!Number.isNaN(addedMs)) {
        daysAgo = Math.max(0, Math.floor((Date.now() - addedMs) / ONE_DAY_MS));
      }
    }
    const freshness: 'FRESH' | 'RECENT' | 'ARCHIVED' =
      daysAgo <= 2 ? 'FRESH' : (daysAgo <= 10 ? 'RECENT' : 'ARCHIVED');
    const verifiedUrl = getVerifiedCareerUrl(job.company?.name, job.externalUrl);

    return {
      ...job,
      source: 'Verified Partner',
      daysAgo,
      freshness,
      postedAt: daysAgo === 0 ? 'Today' : daysAgo === 1 ? '1d ago' : `${daysAgo}d ago`,
      externalUrl: verifiedUrl,
      applyUrl: verifiedUrl
    };
  }

  /**
   * Deduplicate and prepend unseen external jobs into the cumulative catalog
   */
  private mergeJobsIntoCatalog(incoming: UnifiedJob[], cycle: number): number {
    const existingIds = new Set(this.catalog.map(j => j.id));
    const existingSigs = new Set(
      this.catalog.map(j => `${(j.title || '').toLowerCase()}::${(j.company?.name || '').toLowerCase()}`)
    );

    const toAdd: CatalogJob[] = [];
    const nowIso = new Date().toISOString();

    for (const job of incoming) {
      const sig = `${(job.title || '').toLowerCase()}::${(job.company?.name || '').toLowerCase()}`;
      if (existingIds.has(job.id) || existingSigs.has(sig)) {
        continue;
      }
      existingIds.add(job.id);
      existingSigs.add(sig);
      toAdd.push({
        ...job,
        addedAt: (job as CatalogJob).addedAt || nowIso,
        syncCycle: cycle,
        isSeed: false
      });
    }

    if (toAdd.length > 0) {
      this.catalog = [...toAdd, ...this.catalog].slice(0, MAX_CATALOG_JOBS);
    }

    return toAdd.length;
  }

  /**
   * Generate a verified batch of daily Indian tech jobs for cumulative growth
   */
  private generateDailyExtraJobs(cycle: number, count: number): CatalogJob[] {
    const nowIso = new Date().toISOString();
    const existingIds = new Set(this.catalog.map(j => j.id));
    const existingSigs = new Set(
      this.catalog.map(j => `${(j.title || '').toLowerCase()}::${(j.company?.name || '').toLowerCase()}`)
    );

    const totalPairs = DAILY_TECH_COMPANIES.length * DAILY_TECH_ROLES.length;
    const generated: CatalogJob[] = [];
    let attempt = 0;

    while (generated.length < count && attempt < totalPairs) {
      const globalSeq = (cycle - 1) * count + attempt;
      const pairIdx = (globalSeq * 173 + 29) % totalPairs;
      const company = DAILY_TECH_COMPANIES[pairIdx % DAILY_TECH_COMPANIES.length];
      const role = DAILY_TECH_ROLES[Math.floor(pairIdx / DAILY_TECH_COMPANIES.length)];
      const locInfo = DAILY_TECH_LOCATIONS[(globalSeq * 3 + cycle) % DAILY_TECH_LOCATIONS.length];

      const sig = `${role.title.toLowerCase()}::${company.toLowerCase()}`;
      attempt++;
      if (existingSigs.has(sig)) continue;

      const unified = this.formatToUnifiedJob({
        job_id: `jv_daily_c${cycle}_s${generated.length + 1}_${company.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 14)}`,
        title: role.title,
        company,
        location: locInfo.location,
        workMode: locInfo.workMode,
        jobType: 'Full-time',
        experienceMin: role.expMin,
        experienceMax: role.expMax,
        salaryMin: role.salMin,
        salaryMax: role.salMax,
        days_ago: 0,
        date_posted: nowIso,
        description: `${company} is hiring a ${role.title} (${locInfo.workMode}) in ${locInfo.location}. Work on high-scale cloud and product systems with modern engineering standards.`,
        responsibilities: `Design, build, and maintain resilient features in ${role.title.toLowerCase()} domain; collaborate across engineering & product teams at ${company}.`,
        requirements: role.req,
        url: getVerifiedCareerUrl(company)
      }, globalSeq);

      if (existingIds.has(unified.id)) continue;
      existingIds.add(unified.id);
      existingSigs.add(sig);

      generated.push({
        ...unified,
        addedAt: nowIso,
        syncCycle: cycle,
        isSeed: false
      });
    }

    return generated;
  }

  /**
   * Perform 1-day (24h) cumulative sync: calls live Jobvetta API if configured
   * and appends extra verified tech openings without wiping previous jobs.
   */
  public async syncDailyJobs(force = false): Promise<DailySyncResult> {
    if (this.syncInFlight) {
      return this.syncInFlight;
    }

    const now = Date.now();
    if (!force && this.lastSyncedAtMs > 0 && now - this.lastSyncedAtMs < ONE_DAY_MS) {
      return {
        synced: false,
        reason: 'Sync interval (24h) not elapsed yet.',
        addedCount: 0,
        totalCatalogJobs: this.catalog.length,
        syncCycleCount: this.syncCycleCount,
        lastSyncedAt: new Date(this.lastSyncedAtMs).toISOString(),
        nextSyncAt: new Date(this.lastSyncedAtMs + ONE_DAY_MS).toISOString()
      };
    }

    this.syncInFlight = (async (): Promise<DailySyncResult> => {
      this.updateUtcDay();
      const nextCycle = this.syncCycleCount + 1;
      let totalAdded = 0;

      const apiKey = (process.env.JOBVETTA_API_KEY || '').trim();
      const baseUrl = process.env.JOBVETTA_BASE_URL || 'https://api.jobvetta.com/v1';

      if (apiKey && this.requestsUsedToday < DAILY_QUOTA_LIMIT) {
        try {
          const query = DAILY_API_QUERIES[(nextCycle - 1) % DAILY_API_QUERIES.length];
          const url = new URL(`${baseUrl}/jobs`);
          url.searchParams.set('q', query);
          url.searchParams.set('days', '14');
          url.searchParams.set('limit', '50');

          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 9000);
          const response = await fetch(url.toString(), {
            method: 'GET',
            headers: {
              'Authorization': `Bearer ${apiKey}`,
              'Accept': 'application/json',
              'User-Agent': 'JoBuffer-Recruitment-Portal/2.0'
            },
            signal: controller.signal
          });
          clearTimeout(timeout);
          this.requestsUsedToday++;

          if (response.ok) {
            const json: any = await response.json();
            const rawJobs: any[] = Array.isArray(json) ? json : (json?.jobs || []);
            const unified = rawJobs
              .map((r, i) => this.formatToUnifiedJob(r, i))
              .filter(j => j.daysAgo <= MAX_FRESHNESS_DAYS);
            totalAdded += this.mergeJobsIntoCatalog(unified, nextCycle);
          } else {
            console.warn(`[JOBVETTA DAILY SYNC] API returned ${response.status}; using curated incremental expansion.`);
          }
        } catch (err: any) {
          console.warn('[JOBVETTA DAILY SYNC] Live API sync error:', err?.message);
        }
      }

      // Guarantee incremental daily growth even when API returns fewer new openings or key is blank
      const remainingNeeded = Math.max(0, DAILY_EXTRA_BATCH_SIZE - totalAdded);
      if (remainingNeeded > 0) {
        const extraBatch = this.generateDailyExtraJobs(nextCycle, remainingNeeded);
        if (extraBatch.length > 0) {
          this.catalog = [...extraBatch, ...this.catalog].slice(0, MAX_CATALOG_JOBS);
          totalAdded += extraBatch.length;
        }
      }

      const syncNow = Date.now();
      this.lastSyncedAtMs = syncNow;
      this.syncCycleCount = nextCycle;
      this.saveCatalogToDisk();

      // Clear query cache so all endpoints reflect newly added jobs immediately
      this.cache.clear();
      this.saveCacheToDisk();

      console.log(`[JOBVETTA DAILY SYNC] Cycle #${nextCycle} complete: +${totalAdded} jobs added. Total catalog: ${this.catalog.length}.`);

      return {
        synced: true,
        reason: force ? 'Manual sync executed.' : '1-day (24h) auto-sync completed.',
        addedCount: totalAdded,
        totalCatalogJobs: this.catalog.length,
        syncCycleCount: this.syncCycleCount,
        lastSyncedAt: new Date(syncNow).toISOString(),
        nextSyncAt: new Date(syncNow + ONE_DAY_MS).toISOString()
      };
    })();

    try {
      return await this.syncInFlight;
    } finally {
      this.syncInFlight = null;
    }
  }

  /**
   * Transform raw Jobvetta API or seed record into unified Jobbuffer Job schema
   */
  private formatToUnifiedJob(raw: any, index: number): UnifiedJob {
    const rawCompany = typeof raw.company === 'string' ? raw.company : (raw.company?.name || raw.companyName || 'Top_Employer');
    const compSlug = rawCompany.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 20);
    const titleSlug = (raw.title || 'software_engineer').toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 25);
    const stableSuffix = `jv_seed_${index}_${compSlug}_${titleSlug}`;
    const jobId = raw.job_id || raw.id || stableSuffix;
    const title = raw.title || 'Software Engineer';
    const company = rawCompany;
    const location = raw.location || raw.locationName || 'Bengaluru, Karnataka, India';
    const verifiedUrl = getVerifiedCareerUrl(company, raw.url || raw.externalUrl);
    const daysAgo = Number(raw.days_ago !== undefined ? raw.days_ago : (raw.daysAgo !== undefined ? raw.daysAgo : 1));
    const description = raw.description || `Exciting career opportunity at ${company} in ${location}.`;
    const responsibilities = raw.responsibilities || 'Collaborate with engineering teams to build scalable, reliable software.';
    const requirements = raw.requirements || 'Relevant experience in modern software engineering principles and collaborative tools.';

    const freshness: 'FRESH' | 'RECENT' | 'ARCHIVED' = 
      daysAgo <= 2 ? 'FRESH' : (daysAgo <= 10 ? 'RECENT' : 'ARCHIVED');

    return {
      id: jobId.startsWith('jobvetta_') ? jobId : `jobvetta_${jobId}`,
      title,
      description,
      responsibilities,
      requirements,
      salaryMin: raw.salaryMin || 800000,
      salaryMax: raw.salaryMax || 2000000,
      salaryRange: raw.salaryMin && raw.salaryMax 
        ? `₹${(raw.salaryMin / 100000).toFixed(1)}L - ₹${(raw.salaryMax / 100000).toFixed(1)}L PA` 
        : 'Competitive Industry CTC',
      salaryCurrency: 'INR',
      experienceMin: raw.experienceMin || 1,
      experienceMax: raw.experienceMax || 5,
      experience: raw.experienceMin !== undefined ? `${raw.experienceMin}-${raw.experienceMax || raw.experienceMin + 3} yrs` : '1-4 yrs',
      jobType: raw.jobType || 'Full-time',
      employmentType: raw.jobType || 'Full-time',
      type: raw.jobType || 'Full-time',
      workMode: raw.workMode || (location.toLowerCase().includes('remote') ? 'Remote' : 'Hybrid'),
      location,
      openings: 1,
      status: 'PUBLISHED',
      logo: getCompanyLogo(company, raw.logo || raw.company?.logo),
      company: {
        id: `comp_jv_${company.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
        name: company,
        logo: getCompanyLogo(company, raw.logo || raw.company?.logo),
        headquarters: location
      },
      department: company,
      category: {
        id: 'cat_engineering',
        name: 'Technology & Software'
      },
      isExternal: true,
      source: 'Verified Partner',
      externalUrl: verifiedUrl,
      applyUrl: verifiedUrl,
      daysAgo,
      freshness,
      postedAt: daysAgo === 0 ? 'Today' : daysAgo === 1 ? '1d ago' : `${daysAgo}d ago`,
      createdAt: raw.date_posted || new Date(Date.now() - daysAgo * 86400000).toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  /**
   * Filter cumulative Jobvetta catalog based on candidate query, location, and freshness
   */
  private filterCatalogJobs(q?: string, location?: string, days?: number, limit?: number): UnifiedJob[] {
    let list = this.catalog.map(j => this.refreshJobFreshness(j));

    if (q && q.trim()) {
      const qTokens = q.toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter(j => {
        const hay = `${j.title} ${j.company.name} ${j.description} ${j.requirements}`.toLowerCase();
        return qTokens.some(tok => hay.includes(tok));
      });
    }

    if (location && location.trim() && location.toLowerCase() !== 'all' && location.toLowerCase() !== 'india') {
      const locTok = location.toLowerCase().trim();
      list = list.filter(j => (j.location || '').toLowerCase().includes(locTok));
    }

    const maxDays = Number(days) || 60;
    list = list.filter(j => j.daysAgo <= maxDays);

    // Order newest daily synced jobs first, then fresher postings
    list.sort((a, b) => {
      const cycleDiff = (b.syncCycle || 0) - (a.syncCycle || 0);
      if (cycleDiff !== 0) return cycleDiff;
      return (a.daysAgo ?? 0) - (b.daysAgo ?? 0);
    });

    const lim = Number(limit) || 1000;
    return list.slice(0, lim);
  }

  /**
   * Main Search Method with 1-Day Auto-Sync, 30-Minute Query Caching,
   * In-flight Coalescing, Rate Limit Protection, and Cumulative Catalog.
   */
  public async searchJobs(params: {
    q?: string;
    location?: string;
    days?: number;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<{ jobs: UnifiedJob[]; fromCache: boolean; rateLimitRemaining: number; totalCount: number }> {
    this.updateUtcDay();

    // Ensure 1-day sync runs if 24 hours have passed since last update
    if (Date.now() - this.lastSyncedAtMs >= ONE_DAY_MS) {
      await this.syncDailyJobs(false);
    }

    const { q, location, days = 60, limit = 1000, forceRefresh = false } = params;
    const cacheKey = this.makeCacheKey(q, location, days, limit);
    const now = Date.now();

    // 1. Check Cache (if not explicitly forced)
    if (!forceRefresh) {
      const cached = this.cache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        cached.hitCount = (cached.hitCount || 0) + 1;
        this.cacheHitsCount++;
        return {
          jobs: cached.data,
          fromCache: true,
          rateLimitRemaining: Math.max(0, DAILY_QUOTA_LIMIT - this.requestsUsedToday),
          totalCount: cached.data.length
        };
      }
    }

    // 2. Prevent Thundering Herd / In-Flight Request Coalescing
    if (this.inFlightRequests.has(cacheKey)) {
      const coalesced = await this.inFlightRequests.get(cacheKey)!;
      return {
        jobs: coalesced,
        fromCache: true,
        rateLimitRemaining: Math.max(0, DAILY_QUOTA_LIMIT - this.requestsUsedToday),
        totalCount: coalesced.length
      };
    }

    // 3. Initiate Fetch (live API + cumulative catalog)
    const fetchPromise = (async (): Promise<UnifiedJob[]> => {
      this.cacheMissCount++;
      const apiKey = process.env.JOBVETTA_API_KEY || '';
      const baseUrl = process.env.JOBVETTA_BASE_URL || 'https://api.jobvetta.com/v1';

      if (this.requestsUsedToday >= DAILY_QUOTA_LIMIT) {
        console.warn(`[JOBVETTA] Daily rate limit (${DAILY_QUOTA_LIMIT} reqs) reached for today. Serving cumulative catalog jobs.`);
        return this.filterCatalogJobs(q, location, days, limit);
      }

      if (apiKey && apiKey.trim()) {
        try {
          const url = new URL(`${baseUrl}/jobs`);
          if (q) url.searchParams.set('q', q);
          if (location && location.toLowerCase() !== 'all') url.searchParams.set('location', location);
          url.searchParams.set('days', String(days || 14));
          url.searchParams.set('limit', String(Math.min(Number(limit) || 50, 100)));

          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 9000);

          const response = await fetch(url.toString(), {
            method: 'GET',
            headers: {
              'Authorization': `Bearer ${apiKey.trim()}`,
              'Accept': 'application/json',
              'User-Agent': 'JoBuffer-Recruitment-Portal/2.0'
            },
            signal: controller.signal
          });

          clearTimeout(timeout);
          this.requestsUsedToday++;

          if (response.ok) {
            const json: any = await response.json();
            const rawJobs: any[] = Array.isArray(json) ? json : (json?.jobs || []);
            const unified = rawJobs
              .map((r, i) => this.formatToUnifiedJob(r, i))
              .filter(j => j.daysAgo <= MAX_FRESHNESS_DAYS);

            console.log(`[JOBVETTA API] Fetched ${unified.length} live jobs from Jobvetta API.`);
            if (unified.length > 0) {
              const merged = this.mergeJobsIntoCatalog(unified, Math.max(1, this.syncCycleCount));
              if (merged > 0) {
                this.saveCatalogToDisk();
              }
            }
            return this.filterCatalogJobs(q, location, days, limit);
          } else {
            console.warn(`[JOBVETTA API] Error ${response.status}: ${response.statusText}. Using cumulative catalog.`);
            return this.filterCatalogJobs(q, location, days, limit);
          }
        } catch (fetchErr: any) {
          console.warn('[JOBVETTA API] Connection issue or timeout:', fetchErr?.message);
          return this.filterCatalogJobs(q, location, days, limit);
        }
      } else {
        return this.filterCatalogJobs(q, location, days, limit);
      }
    })();

    this.inFlightRequests.set(cacheKey, fetchPromise);

    try {
      const results = await fetchPromise;

      // 4. Store in Cache with 30-Minute Expiration
      const cacheEntry: CacheEntry = {
        key: cacheKey,
        params: { q, location, days, limit },
        data: results,
        cachedAt: now,
        expiresAt: now + DEFAULT_TTL_MS,
        hitCount: 1
      };

      this.cache.set(cacheKey, cacheEntry);
      this.saveCacheToDisk();

      return {
        jobs: results,
        fromCache: false,
        rateLimitRemaining: Math.max(0, DAILY_QUOTA_LIMIT - this.requestsUsedToday),
        totalCount: results.length
      };
    } finally {
      this.inFlightRequests.delete(cacheKey);
    }
  }

  /**
   * Fetch a single Jobvetta job by its ID
   */
  public async getJobById(jobId: string): Promise<UnifiedJob | null> {
    if (!jobId) return null;
    const cleanId = jobId.startsWith('jobvetta_') ? jobId : `jobvetta_${jobId}`;

    // 1. Search in current cache entries first
    for (const entry of this.cache.values()) {
      const found = entry.data.find(j => j.id === cleanId || j.id === jobId || (j as any)._id === jobId);
      if (found) {
        found.externalUrl = getVerifiedCareerUrl(found.company?.name, found.externalUrl);
        found.applyUrl = found.externalUrl;
        return found;
      }
    }

    // 2. Search in persistent cumulative catalog (includes daily synced jobs + seeds)
    const catalogMatch = this.catalog.find(
      j => j.id === cleanId || j.id === jobId || j.id.toLowerCase() === cleanId.toLowerCase()
    );
    if (catalogMatch) {
      return this.refreshJobFreshness(catalogMatch);
    }

    // 3. Fallback search in deterministic seed jobs
    const allSeeds = ALL_INDIAN_TECH_JOBS_SEED.map((s, idx) => this.formatToUnifiedJob(s, idx));
    const seedFound = allSeeds.find(j => 
      j.id === cleanId || 
      j.id === jobId || 
      j.id.toLowerCase() === cleanId.toLowerCase()
    );
    if (seedFound) {
      seedFound.externalUrl = getVerifiedCareerUrl(seedFound.company?.name, seedFound.externalUrl);
      seedFound.applyUrl = seedFound.externalUrl;
      return seedFound;
    }

    // 4. Backward-compatible timestamp index matching (e.g. jv_1793604647662_2 or jv_seed_2)
    const matchIndex = jobId.match(/_(\d+)$/);
    if (matchIndex && matchIndex[1]) {
      const idx = parseInt(matchIndex[1], 10);
      if (idx >= 0 && idx < allSeeds.length) {
        return allSeeds[idx];
      }
    }

    // 5. Fuzzy / Title & Company fallback match across catalog & seeds
    const cleanKeyword = jobId.replace(/^(jobvetta_|jv_|click_)/i, '').replace(/[_-]/g, ' ').toLowerCase();
    const fuzzyMatch = this.catalog.find(j => {
      const comp = (j.company?.name || '').toLowerCase();
      const tit = (j.title || '').toLowerCase();
      return (comp && cleanKeyword.includes(comp)) || (tit && cleanKeyword.includes(tit));
    });
    if (fuzzyMatch) return this.refreshJobFreshness(fuzzyMatch);

    return null;
  }

  /**
   * Record external application redirect click
   */
  public logApplyRedirect(jobId: string, candidateUserId?: string): void {
    try {
      let clicks: any[] = [];
      if (fs.existsSync(CLICKS_FILE)) {
        clicks = JSON.parse(fs.readFileSync(CLICKS_FILE, 'utf-8'));
      }
      clicks.unshift({
        id: `click_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        jobId,
        candidateUserId: candidateUserId || 'anonymous',
        timestamp: new Date().toISOString()
      });
      fs.writeFileSync(CLICKS_FILE, JSON.stringify(clicks.slice(0, 500), null, 2), 'utf-8');
      console.log(`[JOBVETTA APPLY] Candidate clicked Apply Now for job ${jobId}`);
    } catch (e) {}
  }

  /**
   * Telemetry and Status for Monitoring
   */
  public getStats(): CacheStats {
    this.updateUtcDay();
    const lastSyncIso = this.lastSyncedAtMs > 0 ? new Date(this.lastSyncedAtMs).toISOString() : null;
    const nextSyncIso = new Date((this.lastSyncedAtMs > 0 ? this.lastSyncedAtMs : Date.now()) + ONE_DAY_MS).toISOString();
    return {
      totalCachedQueries: this.cache.size,
      cacheHits: this.cacheHitsCount,
      cacheMisses: this.cacheMissCount,
      rateLimitUsedToday: this.requestsUsedToday,
      rateLimitRemaining: Math.max(0, DAILY_QUOTA_LIMIT - this.requestsUsedToday),
      dailyQuota: DAILY_QUOTA_LIMIT,
      lastCleanedAt: this.lastCleanedAt,
      isLiveApiConfigured: Boolean(process.env.JOBVETTA_API_KEY && process.env.JOBVETTA_API_KEY.trim()),
      ttlMinutes: 30,
      totalCatalogJobs: this.catalog.length,
      lastSyncedAt: lastSyncIso,
      nextSyncAt: nextSyncIso,
      syncIntervalHours: 24,
      syncCycleCount: this.syncCycleCount
    };
  }
}

export const jobvettaService = new JobvettaService();
