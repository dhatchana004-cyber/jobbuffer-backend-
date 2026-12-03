import fs from 'fs';
import path from 'path';

export interface ParsedResumeData {
  headline: string;
  bio: string;
  skills: string[];
  education: Array<{
    degree: string;
    institution: string;
    year: string;
    grade?: string;
    field?: string;
  }>;
  experience: string;
  experienceList: Array<{
    role: string;
    company: string;
    duration: string;
    location?: string;
    description?: string;
    skillsUsed?: string[];
  }>;
  projects: Array<{
    title: string;
    description: string;
    tech?: string;
  }>;
  certifications: string[];
  languages: string[];
  links: {
    github?: string;
    linkedin?: string;
    portfolio?: string;
  };
  location: string;
  phone?: string;
  email?: string;
  name?: string;
}

const KNOWN_SKILLS = [
  'Python', 'Java', 'C++', 'C#', '.NET', 'ASP.NET', 'Go', 'Golang', 'Rust', 'PHP', 'Ruby', 'Swift', 'Kotlin', 'Dart',
  'JavaScript', 'TypeScript', 'React.js', 'ReactJS', 'React', 'React Native', 'AngularJS', 'Angular', 'Vue.js',
  'Next.js', 'Redux', 'Svelte', 'Node.js', 'NodeJS', 'Express.js', 'Express', 'NestJS', 'Django', 'Django REST Framework',
  'Django ORM', 'Flask', 'FastAPI', 'Spring Boot', 'Hibernate', 'Laravel', 'HTML5', 'HTML', 'CSS3', 'CSS', 'SASS',
  'Bootstrap', 'Tailwind CSS', 'Tailwind', 'Material UI', 'jQuery', 'AJAX',
  'PostgreSQL', 'MySQL', 'MongoDB', 'SQLite', 'SQLite3', 'Redis', 'Oracle', 'SQL', 'SQLAlchemy', 'Prisma', 'Firebase',
  'Docker', 'Kubernetes', 'AWS', 'Azure', 'GCP', 'Google Cloud', 'Terraform', 'Jenkins', 'CI/CD', 'Nginx',
  'Git', 'GitHub', 'GitLab', 'Bitbucket', 'Postman', 'Swagger', 'REST API', 'REST APIs', 'RESTful APIs', 'GraphQL',
  'JWT', 'OAuth', 'Linux', 'Ubuntu', 'Windows',
  'NumPy', 'Pandas', 'Matplotlib', 'Seaborn', 'Scikit-learn', 'PyTorch', 'TensorFlow', 'Keras', 'OpenCV',
  'Power BI', 'Tableau', 'Excel', 'MS Excel', 'Figma', 'Adobe XD', 'Adobe Photoshop', 'Photoshop', 'Canva',
  'Selenium', 'Cypress', 'Playwright', 'JUnit', 'PyTest', 'JIRA', 'Agile', 'Scrum', 'VS Code', 'PyCharm'
];

const KNOWN_CITIES = [
  'Chennai', 'Bangalore', 'Bengaluru', 'Hyderabad', 'Mumbai', 'Pune', 'Coimbatore',
  'Delhi', 'New Delhi', 'Noida', 'Gurgaon', 'Gurugram', 'Kolkata', 'Ahmedabad',
  'Kochi', 'Trivandrum', 'Thiruvananthapuram', 'Madurai', 'Trichy', 'Tiruchirappalli',
  'Salem', 'Erode', 'Vellore', 'Tirunelveli', 'Thanjavur', 'Dindigul', 'Hosur', 'Karur'
];

const PROTECTED_TERMS = [
  'JavaScript', 'TypeScript', 'ReactJS', 'NextJS', 'NodeJS', 'NodeJs', 'AngularJS',
  'PostgreSQL', 'MySQL', 'MongoDB', 'SQLite', 'FastAPI', 'FastApi', 'GitHub', 'GitLab',
  'PyTorch', 'TensorFlow', 'Matplotlib', 'SQLAlchemy', 'GraphQL', 'NestJS', 'DevOps',
  'LinkedIn', 'YouTube', 'macOS', 'iOS', 'OAuth', 'PyTest', 'PyCharm', 'JUnit',
  'Bootstrap', 'FullStack', 'VisualStudioCode', 'VSCode', 'AdobePhotoshop',
  'GTN', 'SSN', 'SBM', 'CRM', 'ERP', 'NPF', 'TCS', 'Infosys', 'Wipro', 'Zoho',
  'DesiCrew', 'CrewSolutions', 'Technosoft', 'SwiftMart', 'InnoTrack'
];

function cleanSpacedText(str: string): string {
  if (!str) return '';
  let s = str
    .replace(/[\uf0b7\uf06c\uf0a7\uf0d8\uf0fc\uf076▪●➢➤✉️]+/g, ' ')
    .replace(/\u00a0/g, ' ');

  // Insert space before capitalized words glued together, EXCEPT inside protected identifiers
  const placeholders: Array<{ key: string; val: string }> = [];
  let idx = 0;
  for (const term of PROTECTED_TERMS) {
    const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    s = s.replace(regex, (m) => {
      const key = `__PROT_${idx++}__`;
      placeholders.push({ key, val: m });
      return key;
    });
  }

  s = s
    .replace(/TechnicalSkills/gi, 'Technical Skills')
    .replace(/ProfileSummary/gi, 'Profile Summary')
    .replace(/ProfessionalSummary/gi, 'Professional Summary')
    .replace(/WorkExperience/gi, 'Work Experience')
    .replace(/ProfessionalExperience/gi, 'Professional Experience')
    .replace(/AcademicQualification/gi, 'Academic Qualification')
    .replace(/ProgrammingLanguages/gi, 'Programming Languages')
    .replace(/WebDevelopment/gi, 'Web Development')
    .replace(/DataAnalysisTools/gi, 'Data Analysis Tools')
    .replace(/VersionControl/gi, 'Version Control')
    .replace(/SoftwareTools/gi, 'Software Tools')
    .replace(/KeyContributions/gi, 'Key Contributions')
    .replace(/FullStack/gi, 'Full Stack')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d{4})/g, '$1 $2')
    .replace(/(\d{4})([a-zA-Z])/g, '$1 $2')
    .replace(/([a-z])([.,;:])([A-Za-z])/g, '$1$2 $3')
    .replace(/\s+/g, ' ')
    .trim();

  for (const p of placeholders) {
    s = s.replace(p.key, p.val);
  }

  // Friendly spacing fixes for common glued tokens
  s = s
    .replace(/DesiCrew/g, 'Desi Crew')
    .replace(/CrewSolutions/g, 'Crew Solutions')
    .replace(/ArtsandScience/gi, 'Arts and Science')
    .replace(/Artsand/gi, 'Arts and ')
    .replace(/andScience/gi, 'and Science')
    .replace(/toTillnow/gi, 'to Till now')
    .replace(/toTilldate/gi, 'to Till date')
    .replace(/\s+/g, ' ')
    .trim();

  return s;
}

function normalizeSkillName(s: string): string | null {
  const clean = s.replace(/^[\-\*•\s]+|[\.\s]+$/g, '').trim();
  if (!clean || clean.length < 1) return null;
  if (/^\d+$/.test(clean)) return null;
  const lower = clean.toLowerCase().replace(/[\s\-_.]/g, '');

  if (lower === 'python') return 'Python';
  if (lower === 'java') return 'Java';
  if (lower === 'c++' || lower === 'cpp') return 'C++';
  if (lower === 'c#' || lower === 'csharp') return 'C#';
  if (lower === 'javascript' || lower === 'js') return 'JavaScript';
  if (lower === 'typescript' || lower === 'ts') return 'TypeScript';
  if (lower === 'reactjs' || lower === 'react') return 'React.js';
  if (lower === 'reactnative') return 'React Native';
  if (lower === 'angularjs' || lower === 'angular') return clean.toLowerCase().includes('js') ? 'AngularJS' : 'Angular';
  if (lower === 'vuejs' || lower === 'vue') return 'Vue.js';
  if (lower === 'nextjs' || lower === 'next') return 'Next.js';
  if (lower === 'nodejs' || lower === 'node') return 'Node.js';
  if (lower === 'expressjs' || lower === 'express') return 'Express.js';
  if (lower === 'django') return 'Django';
  if (lower === 'djangorestframework' || lower === 'drf') return 'Django REST Framework';
  if (lower === 'djangoorm') return 'Django ORM';
  if (lower === 'flask') return 'Flask';
  if (lower === 'fastapi') return 'FastAPI';
  if (lower === 'springboot') return 'Spring Boot';
  if (lower === 'html' || lower === 'html5') return 'HTML5';
  if (lower === 'css' || lower === 'css3') return 'CSS3';
  if (lower === 'bootstrap') return 'Bootstrap';
  if (lower.startsWith('tailwind')) return 'Tailwind CSS';
  if (lower === 'postgresql' || lower === 'postgres') return 'PostgreSQL';
  if (lower === 'mysql') return 'MySQL';
  if (lower === 'mongodb' || lower === 'mongo') return 'MongoDB';
  if (lower.startsWith('sqlite')) return 'SQLite';
  if (lower === 'sql') return 'SQL';
  if (lower === 'sqlalchemy') return 'SQLAlchemy';
  if (lower === 'redis') return 'Redis';
  if (lower === 'docker') return 'Docker';
  if (lower === 'kubernetes' || lower === 'k8s') return 'Kubernetes';
  if (lower === 'git') return 'Git';
  if (lower === 'github') return 'GitHub';
  if (lower === 'gitlab') return 'GitLab';
  if (lower === 'postman') return 'Postman';
  if (lower === 'restapi' || lower === 'restapis' || lower === 'restfulapi' || lower === 'restfulapis') return 'REST APIs';
  if (lower === 'graphql') return 'GraphQL';
  if (lower === 'linux') return 'Linux';
  if (lower === 'ubuntu') return 'Ubuntu';
  if (lower === 'windows') return 'Windows';
  if (lower === 'numpy') return 'NumPy';
  if (lower === 'pandas') return 'Pandas';
  if (lower === 'matplotlib') return 'Matplotlib';
  if (lower === 'pytorch') return 'PyTorch';
  if (lower === 'tensorflow') return 'TensorFlow';
  if (lower === 'aws') return 'AWS';
  if (lower === 'azure') return 'Azure';
  if (lower === 'gcp' || lower === 'googlecloud') return 'Google Cloud (GCP)';
  if (lower === 'jira' || lower === 'jirabasic') return 'JIRA';
  if (lower === 'vscode' || lower === 'visualstudiocode') return 'VS Code';
  if (lower === 'pycharm') return 'PyCharm';
  if (lower === 'excel' || lower === 'msexcel') return 'Excel';
  if (lower === 'adobephotoshop' || lower === 'photoshop') return 'Adobe Photoshop';
  if (lower === 'powerbi') return 'Power BI';

  return cleanSpacedText(clean);
}

type SectionKey =
  | 'header'
  | 'summary'
  | 'skills'
  | 'experience'
  | 'education'
  | 'projects'
  | 'certifications'
  | 'languages'
  | 'declaration';

function detectSectionHeader(rawLine: string): SectionKey | null {
  const cleaned = rawLine
    .replace(/[\uf0b7\uf06c\uf0a7▪●➢➤\-_:]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  if (!cleaned || cleaned.length > 45) return null;

  if (/^(?:profile\s*summary|professional\s*summary|career\s*objective|objective|executive\s*summary|summary|about\s*me)$/.test(cleaned)) {
    return 'summary';
  }
  if (/^(?:technical\s*skills|skills|key\s*skills|core\s*competencies|skills\s*&?\s*competencies|technologies|tech\s*stack|tools\s*&?\s*technologies)$/.test(cleaned)) {
    return 'skills';
  }
  if (/^(?:work\s*experience|professional\s*experience|experience|employment\s*history|employment|work\s*history|career\s*history|internships?)$/.test(cleaned)) {
    return 'experience';
  }
  if (/^(?:education|academic\s*qualifications?|academic\s*background|academic\s*details|academics|qualifications|educational\s*qualifications?)$/.test(cleaned)) {
    return 'education';
  }
  if (/^(?:projects?|academic\s*projects?|key\s*projects?|personal\s*projects?|major\s*projects?)$/.test(cleaned)) {
    return 'projects';
  }
  if (/^(?:certifications?|certificates|courses|training|achievements|awards)$/.test(cleaned)) {
    return 'certifications';
  }
  if (/^(?:languages?|languages?\s*known)$/.test(cleaned)) {
    return 'languages';
  }
  if (/^(?:declaration|references?)$/.test(cleaned)) {
    return 'declaration';
  }
  return null;
}

/**
 * Extracts raw text from PDF, DOCX, or text file buffer
 */
export async function extractTextFromResumeBuffer(buffer: Buffer, fileName: string): Promise<string> {
  const lower = (fileName || '').toLowerCase();
  try {
    if (lower.endsWith('.pdf')) {
      const pdfParse = require('pdf-parse');
      const data = await pdfParse(buffer);
      return data.text || '';
    } else if (lower.endsWith('.docx') || lower.endsWith('.doc')) {
      const mammoth = require('mammoth');
      const data = await mammoth.extractRawText({ buffer });
      return data.value || '';
    } else {
      return buffer.toString('utf-8');
    }
  } catch (err: any) {
    console.warn('[ResumeParser] Text extraction warning:', err?.message);
    try {
      return buffer.toString('utf-8');
    } catch {
      return '';
    }
  }
}

/**
 * Parses structured candidate profile data from raw resume text with zero fake fallbacks
 */
export function parseResumeText(rawText: string, defaultName: string = ''): ParsedResumeData {
  const text = (rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = text.split('\n').map(l => l.replace(/\s+/g, ' ').trim());

  // 1. Split text accurately into sections by heading lines
  const sections: Record<SectionKey, string[]> = {
    header: [],
    summary: [],
    skills: [],
    experience: [],
    education: [],
    projects: [],
    certifications: [],
    languages: [],
    declaration: []
  };

  let currentSection: SectionKey = 'header';
  for (const line of rawLines) {
    if (!line) continue;
    const detected = detectSectionHeader(line);
    if (detected) {
      currentSection = detected;
      continue;
    }
    sections[currentSection].push(line);
  }

  // Handle inline Project1:/Project2: inside Experience section when no separate Projects heading existed
  const filteredExpLines: string[] = [];
  let movingToProject = false;
  for (const line of sections.experience) {
    if (/^(?:Project\s*\d+\s*:)/i.test(line)) {
      movingToProject = true;
    }
    if (movingToProject) {
      sections.projects.push(line);
    } else {
      filteredExpLines.push(line);
    }
  }
  sections.experience = filteredExpLines;

  // 2. EXTRACT CONTACT DETAILS (Phone, Email, Location, Links)
  const phoneMatch = text.match(/(?:\+91[\s-]?)?[6-9]\d{9}\b/);
  const phone = phoneMatch ? phoneMatch[0].replace(/\s+/g, '') : undefined;

  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const email = emailMatch ? emailMatch[0].toLowerCase() : undefined;

  const links: { github?: string; linkedin?: string; portfolio?: string } = {};
  const githubMatch = text.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_-]+/i);
  if (githubMatch) links.github = githubMatch[0].startsWith('http') ? githubMatch[0] : `https://${githubMatch[0]}`;
  const linkedinMatch = text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+/i);
  if (linkedinMatch) links.linkedin = linkedinMatch[0].startsWith('http') ? linkedinMatch[0] : `https://${linkedinMatch[0]}`;

  // Extract location from Header, Declaration ("Place: Chennai"), or Experience city mentions
  let location = '';
  const contactSearchText = [
    ...sections.header,
    ...sections.declaration,
    ...sections.experience.slice(0, 4)
  ].join('\n');

  const explicitPlaceMatch = contactSearchText.match(/(?:Place|Location|City|Address)\s*:\s*([A-Za-z][A-Za-z\s,.-]{2,40})/i);
  if (explicitPlaceMatch && explicitPlaceMatch[1]) {
    const candidatePlace = explicitPlaceMatch[1].split('\n')[0].trim().replace(/[.,]+$/, '');
    if (candidatePlace && !/signature|date|declaration/i.test(candidatePlace) && candidatePlace.length >= 3) {
      location = candidatePlace.includes(',') ? candidatePlace : `${candidatePlace}, India`;
    }
  }
  if (!location) {
    for (const city of KNOWN_CITIES) {
      const cityRegex = new RegExp(`\\b${city}\\b`, 'i');
      if (cityRegex.test(contactSearchText)) {
        const canonicalCity = city.toLowerCase() === 'bengaluru' ? 'Bangalore' : city;
        location = `${canonicalCity}, India`;
        break;
      }
    }
  }

  // 3. EXTRACT SKILLS (from Skills section + whole-document scan against KNOWN_SKILLS; NO fake defaults!)
  const skillsSet = new Set<string>();
  for (const skill of KNOWN_SKILLS) {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^a-zA-Z0-9])${escaped}([^a-zA-Z0-9]|$)`, 'i');
    if (regex.test(text)) {
      const norm = normalizeSkillName(skill);
      if (norm) skillsSet.add(norm);
    }
  }

  if (sections.skills.length > 0) {
    const skillsText = sections.skills.join('\n');
    const cleanedSkillsText = skillsText
      .replace(/[\uf0b7\uf06c\uf0a7▪●➢➤]+/g, '')
      .replace(/(?:Programming\s*Languages|Languages|Frontend\s*Technologies|Backend\s*Frameworks|Web\s*Development|Frameworks|Databases?|Database\s*Management|Data\s*Analysis\s*Tools|Version\s*Control|Software\s*Tools|Operating\s*Systems?|API\s*&?\s*Integration|ORM\s*Tools|Libraries|Tools)\s*:/gi, ',');

    const tokens = cleanedSkillsText.split(/[,;\n|\/]+/).map(w => w.trim());
    for (const token of tokens) {
      if (!token || token.length < 2 || token.length > 35 || token.includes(':')) continue;
      if (/^(?:basic|intermediate|advanced|proficient|experience|skills)$/i.test(token)) continue;
      const norm = normalizeSkillName(token);
      if (norm && norm.length >= 2) {
        skillsSet.add(norm);
      }
    }
  }

  const finalSkills = Array.from(skillsSet);

  // 4. EXTRACT HEADLINE / ROLE (from Header, Experience Designation, or Summary — no fabricated fallback)
  let headline = '';
  const roleRegex = /\b(?:developer|engineer|architect|specialist|programmer|analyst|designer|tester|manager|consultant|scientist|administrator|intern)\b/i;

  for (const line of sections.header.slice(0, 6)) {
    const cleaned = cleanSpacedText(line).replace(/^[\-\|\s]+|[\-\|\s]+$/g, '').trim();
    if (!cleaned || cleaned.includes('@') || /\d{8,}/.test(cleaned)) continue;
    if (roleRegex.test(cleaned) && cleaned.length <= 65) {
      headline = cleaned;
      break;
    }
  }

  if (!headline && sections.experience.length > 0) {
    for (const line of sections.experience.slice(0, 6)) {
      const desigMatch = line.match(/Designation\s*:\s*(.+)/i);
      if (desigMatch && desigMatch[1]) {
        headline = cleanSpacedText(desigMatch[1]);
        break;
      }
      const cleaned = cleanSpacedText(line);
      if (roleRegex.test(cleaned) && !cleaned.includes('') && cleaned.length <= 55 && !/developed|designed|built|worked/i.test(cleaned)) {
        headline = cleaned;
        break;
      }
    }
  }

  if (!headline && sections.summary.length > 0) {
    const summaryJoined = cleanSpacedText(sections.summary.join(' '));
    const roleSnippet = summaryJoined.match(/(?:experience\s+(?:in|as\s+(?:a|an)?)\s+|looking\s+for\s+|work\s+as\s+(?:a|an)?\s+)([A-Za-z\s.&+/]{4,40}?(?:Developer|Engineer|Designer|Analyst|Tester|Architect|Specialist))/i);
    if (roleSnippet && roleSnippet[1]) {
      headline = roleSnippet[1].trim();
    }
  }

  // 5. EXTRACT SUMMARY / BIO
  let bio = '';
  if (sections.summary.length > 0) {
    const summaryLines = sections.summary
      .map(l => cleanSpacedText(l))
      .filter(Boolean);
    const joined = summaryLines.join(' ').replace(/\s+/g, ' ').trim();
    if (joined.length > 15) {
      bio = joined.length > 800 ? joined.slice(0, 800).replace(/\s+\S*$/, '') : joined;
    }
  }

  // 6. EXTRACT WORK EXPERIENCE (Strictly from Experience section; NO fake company fallbacks!)
  let experience = '';
  const experienceList: ParsedResumeData['experienceList'] = [];

  if (sections.experience.length > 0) {
    const expLines = sections.experience.map(l => cleanSpacedText(l)).filter(Boolean);
    const joinedExp = expLines.join('\n');

    // Pattern A: Structured key-value ("Current Organization: X", "Duration of Work: Y", "Designation: Z")
    const orgKeyMatch = joinedExp.match(/(?:Current\s*Organization|Organization|Company(?:\s*Name)?)\s*:\s*([^\n]+)/i);
    const durKeyMatch = joinedExp.match(/(?:Duration(?:\s*of\s*Work)?|Period|Tenure)\s*:\s*([^\n]+)/i);
    const desKeyMatch = joinedExp.match(/(?:Designation|Role|Position|Title)\s*:\s*([^\n]+)/i);

    if (orgKeyMatch || durKeyMatch || desKeyMatch) {
      let company = (orgKeyMatch?.[1] || '').replace(/[.,]+$/, '').trim();
      let loc = '';
      if (company.includes(',')) {
        const parts = company.split(',').map(p => p.trim()).filter(Boolean);
        company = parts[0] || company;
        loc = parts.slice(1).join(', ');
      }
      const duration = (durKeyMatch?.[1] || '').replace(/[.,]+$/, '').trim();
      const role = (desKeyMatch?.[1] || headline || '').replace(/[.,]+$/, '').trim();

      if (role || company) {
        experience = [role, company ? `at ${company}` : '', duration ? `(${duration})` : ''].filter(Boolean).join(' ');
        experienceList.push({
          role: role || company,
          company: company || '',
          duration,
          location: loc || location || undefined
        });
      }
    } else {
      // Pattern B: Block / line entries ("Company, City, May 2023 to Till now" OR "Role \n Company — (Feb 2024 – Present)")
      let currentEntry: any = null;
      const bullets: string[] = [];

      const flushEntry = () => {
        if (currentEntry) {
          if (bullets.length > 0) {
            currentEntry.description = bullets.slice(0, 4).join(' ');
          }
          experienceList.push(currentEntry);
          bullets.length = 0;
          currentEntry = null;
        }
      };

      const monthDurationRegex = /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{4}\s*(?:-|–|to)\s*(?:Present|Till\s*now|Till\s*date|Current|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{4}|\d{4})|\d+\s*-?\s*month\s+Internship|\b20\d{2}\s*(?:-|–|to)\s*(?:Present|Till\s*now|20\d{2}))/i;

      for (let i = 0; i < expLines.length; i++) {
        const line = expLines[i];
        const origRaw = sections.experience[i] || line;
        const isBullet = /^[•●▪\-*]/.test(origRaw.trim());

        const durMatch = line.match(monthDurationRegex);

        // Single-line "Technosoft, Bangalore, May 2023 to Till now"
        if (durMatch && !/developed|designed|built|created|collaborated|improved|automated|implemented/i.test(line)) {
          flushEntry();
          const duration = durMatch[1].trim();
          const beforeDur = line.replace(durMatch[0], '').replace(/[\(\)\—–\-|]+$/g, '').trim();
          const commaParts = beforeDur.replace(/^[\-\•\*]+\s*/, '').split(',').map(p => p.trim()).filter(Boolean);

          // Check if previous short line was a Role title (like "Full Stack Python Developer \n SSN College of Engineering, Chennai — (Feb 2024 – Present)")
          let role = '';
          let company = '';
          let loc = '';

          if (commaParts.length >= 2) {
            company = commaParts[0];
            loc = commaParts.slice(1).join(', ');
          } else {
            company = beforeDur;
          }

          if (i > 0 && bullets.length === 0) {
            const prevLine = expLines[i - 1];
            if (prevLine && roleRegex.test(prevLine) && !monthDurationRegex.test(prevLine) && prevLine.length < 60) {
              role = prevLine;
            }
          }

          currentEntry = {
            role: role || headline || company,
            company: company || '',
            duration,
            location: loc || location || undefined
          };
          continue;
        }

        // Check for standalone internship or role heading line when next line has duration
        if (!isBullet && roleRegex.test(line) && line.length < 60 && i + 1 < expLines.length && monthDurationRegex.test(expLines[i + 1])) {
          // Will be captured as prevLine in the next iteration
          continue;
        }

        // Check for standalone "Intern – Python Developer" followed by "Startup Company (6-month Internship)"
        if (!isBullet && roleRegex.test(line) && line.length < 60 && i + 1 < expLines.length && !/developed|built|supported/i.test(expLines[i + 1]) && expLines[i + 1].length < 70) {
          flushEntry();
          const nextLine = expLines[i + 1];
          const parenMatch = nextLine.match(/\(([^)]+)\)/);
          currentEntry = {
            role: line,
            company: nextLine.replace(/\([^)]+\)/, '').trim(),
            duration: parenMatch ? parenMatch[1].trim() : ''
          };
          i++;
          continue;
        }

        // Otherwise treat as bullet description for active entry
        if (currentEntry) {
          bullets.push(line.replace(/^[•●▪\-*]+\s*/, ''));
        }
      }
      flushEntry();

      if (experienceList.length > 0) {
        const first = experienceList[0];
        experience = [
          first.role && first.company && first.role !== first.company ? `${first.role} at ${first.company}` : (first.company || first.role),
          first.duration ? `(${first.duration})` : ''
        ].filter(Boolean).join(' ');
      } else if (expLines.length > 0) {
        experience = expLines[0].slice(0, 120);
      }
    }
  }

  // 7. EXTRACT EDUCATION (Strictly from Education section; NO fake college/degree fallbacks!)
  const educationList: ParsedResumeData['education'] = [];

  if (sections.education.length > 0) {
    const eduLines = sections.education.map(l => cleanSpacedText(l)).filter(Boolean);
    const degreePattern = /\b(B\.?\s*Sc\.?(?:\s*\(?[A-Za-z\s]+\)?)?|B\.?\s*Com\.?(?:\s*\(?[A-Za-z]+\)?)?|B\.?\s*E\.?|B\.?\s*Tech\.?|B\.?\s*C\.?\s*A\.?|BCA|BBA|M\.?\s*Sc\.?|M\.?\s*Tech\.?|M\.?\s*E\.?|MCA|MBA|Diploma|Bachelor(?:'s)?(?:\s+of\s+[A-Za-z\s]+)?|Master(?:'s)?(?:\s+of\s+[A-Za-z\s]+)?|HSC|SSLC|12th|10th)\b/i;
    const instPattern = /(?:College|University|Institute|Academy|School|Vidyalaya|Polytechnic)/i;
    const yearPattern = /(\d{2}\/\d{4}\s*[-–]\s*\d{2}\/\d{4}|\d{4}\s*[-–]\s*\d{4}|\b(?:19|20)\d{2}\b)/;
    const gradePattern = /(\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*CGPA)/i;

    let currentDeg = '';
    let currentInst = '';
    let currentYear = '';
    let currentGrade = '';

    const pushCurrentEdu = () => {
      if (currentDeg || currentInst) {
        educationList.push({
          degree: currentDeg || 'Qualification',
          institution: currentInst || '',
          year: currentYear || '',
          ...(currentGrade ? { grade: currentGrade } : {})
        });
      }
      currentDeg = '';
      currentInst = '';
      currentYear = '';
      currentGrade = '';
    };

    for (const line of eduLines) {
      const degMatch = line.match(degreePattern);
      const hasInst = instPattern.test(line);
      const yrMatch = line.match(yearPattern);
      const grMatch = line.match(gradePattern);

      if (degMatch && hasInst) {
        // Single-line education like: "BCA – Sacred Heart college of Arts & Science, Dindigul (2024) 69 %"
        pushCurrentEdu();
        const parts = line.split(/[–—|]/);
        const degPart = parts[0]?.trim() || degMatch[0];
        let restPart = parts.slice(1).join(' – ').trim();
        if (yrMatch) restPart = restPart.replace(yrMatch[0], '').replace(/[\(\)]/g, '').trim();
        if (grMatch) restPart = restPart.replace(grMatch[0], '').trim();
        restPart = restPart.replace(/[,\s-]+$/, '').trim();

        educationList.push({
          degree: degPart,
          institution: restPart || '',
          year: yrMatch ? yrMatch[0].replace(/(\d{2}\/)(\d{4})/g, '$2').replace(/[-–]/, ' - ') : '',
          ...(grMatch ? { grade: grMatch[0].trim() } : {})
        });
      } else if (degMatch) {
        if (currentDeg) pushCurrentEdu();
        currentDeg = line;
        if (yrMatch) {
          currentYear = yrMatch[0];
          currentDeg = currentDeg.replace(yrMatch[0], '').replace(/[\(\)]/g, '').trim();
        }
      } else if (hasInst) {
        let instClean = line;
        if (yrMatch) {
          currentYear = yrMatch[0];
          instClean = instClean.replace(yrMatch[0], '').replace(/[\(\)]/g, '').trim();
        }
        if (grMatch) {
          currentGrade = grMatch[0];
          instClean = instClean.replace(/\(Graduated\s*with[^)]+\)/gi, '').replace(grMatch[0], '').trim();
        }
        currentInst = instClean.replace(/[,\s-]+$/, '').trim();
        pushCurrentEdu();
      } else if (yrMatch || grMatch) {
        if (yrMatch && !currentYear) currentYear = yrMatch[0];
        if (grMatch && !currentGrade) currentGrade = grMatch[0];
      }
    }
    pushCurrentEdu();
  }

  // 8. EXTRACT PROJECTS (Strictly from Projects section or Project lines; NO fake fallbacks!)
  const projects: ParsedResumeData['projects'] = [];
  if (sections.projects.length > 0) {
    let currProj: { title: string; descLines: string[]; tech?: string } | null = null;

    const flushProj = () => {
      if (currProj && currProj.title) {
        const joinedDesc = currProj.descLines.join(' ').replace(/\s+/g, ' ').trim();
        projects.push({
          title: currProj.title,
          description: joinedDesc.length > 600 ? joinedDesc.slice(0, 600).replace(/\s+\S*$/, '') : joinedDesc,
          tech: currProj.tech || undefined
        });
      }
      currProj = null;
    };

    for (const rawLine of sections.projects) {
      const line = cleanSpacedText(rawLine);
      if (!line) continue;

      const numberedMatch = line.match(/^(?:Project\s*\d+\s*:\s*|\d+\.\s+)(.+)$/i);
      if (numberedMatch) {
        flushProj();
        let titlePart = numberedMatch[1]
          .replace(/Description\s*:[\s\S]*$/i, '')
          .replace(/Client\s*:.*$/i, '')
          .replace(/\s*[-–]\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s*\d{4}.*$/i, '')
          .trim();

        const inlineDescMatch = line.match(/Description\s*:\s*(.+)$/i);
        currProj = {
          title: titlePart || numberedMatch[1].slice(0, 80),
          descLines: inlineDescMatch ? [inlineDescMatch[1].trim()] : []
        };
        continue;
      }

      if (currProj) {
        const techMatch = line.match(/^(?:Tools\s*\/\s*Technologies|Technologies|Tech\s*Stack|Tools)\s*:\s*(.+)$/i);
        if (techMatch) {
          currProj.tech = techMatch[1].trim();
        } else if (/^Description\s*:$/i.test(line) || /^Roles\s*&?\s*Responsibilities\s*:$/i.test(line) || /^Key\s*Contributions\s*:$/i.test(line) || /^Duration\s*:/i.test(line)) {
          continue;
        } else if (/^Description\s*:\s*(.+)/i.test(line)) {
          currProj.descLines.push(line.replace(/^Description\s*:\s*/i, '').trim());
        } else {
          currProj.descLines.push(line.replace(/^[•●▪\-*]+\s*/, ''));
        }
      }
    }
    flushProj();
  }

  // 9. EXTRACT CERTIFICATIONS & LANGUAGES
  const certifications = sections.certifications
    .map(l => cleanSpacedText(l).replace(/^[•●▪\-*]+\s*/, ''))
    .filter(l => l.length > 3 && l.length < 120);

  const languages: string[] = [];
  if (sections.languages.length > 0) {
    const langJoined = cleanSpacedText(sections.languages.join(' '));
    const commonLangs = ['English', 'Tamil', 'Hindi', 'Telugu', 'Malayalam', 'Kannada', 'French', 'German', 'Spanish'];
    for (const lg of commonLangs) {
      if (new RegExp(`\\b${lg}\\b`, 'i').test(langJoined)) {
        languages.push(lg);
      }
    }
  }

  return {
    headline,
    bio,
    skills: finalSkills,
    education: educationList,
    experience,
    experienceList,
    projects,
    certifications,
    languages,
    links,
    location,
    phone,
    email,
    name: defaultName || undefined
  };
}

/**
 * Parses resume for candidate from uploads folder
 */
export async function getParsedResumeForCandidate(
  uploadsDir: string,
  candidateUserId: string,
  primaryFileName?: string,
  candidateName?: string
): Promise<ParsedResumeData | null> {
  try {
    if (!fs.existsSync(uploadsDir)) return null;

    const files = fs.readdirSync(uploadsDir);
    let targetFile = '';

    if (primaryFileName) {
      const clean = decodeURIComponent(path.basename(primaryFileName));
      if (files.includes(clean)) {
        targetFile = clean;
      } else {
        const rawBase = path.basename(primaryFileName);
        if (files.includes(rawBase)) targetFile = rawBase;
      }
    }

    if (!targetFile && candidateUserId) {
      const matching = files
        .filter(f => f.startsWith(candidateUserId))
        .map(f => ({ name: f, time: fs.statSync(path.join(uploadsDir, f)).mtimeMs }))
        .sort((a, b) => b.time - a.time);

      if (matching.length > 0) {
        targetFile = matching[0].name;
      }
    }

    if (!targetFile) return null;

    const fullPath = path.join(uploadsDir, targetFile);
    const buf = fs.readFileSync(fullPath);
    const rawText = await extractTextFromResumeBuffer(buf, targetFile);
    if (!rawText || rawText.trim().length === 0) return null;

    return parseResumeText(rawText, candidateName || '');
  } catch (err) {
    console.warn('[ResumeParser] Error reading/parsing candidate resume:', err);
    return null;
  }
}
