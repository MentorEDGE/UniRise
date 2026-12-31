import type {
  AnyRecord, EntityKind, IndustryProject, StudentCollaboration, IntellectualProperty,
  Author, Biodata, Conference, DB, Faculty, Fdp, Grant, HistoryItem, Honour, Investigator, Publication, School, SeedMoney, Status,
} from './types';
import { AWARD_WEIGHT_DEFAULTS, CONDUCT_ROLES, EMPTY_LINKS, IP_WEIGHT_DEFAULTS, MONTHS } from './types';
import { dateOf, servedOn } from './analytics';

/** Deterministic PRNG so the sample data is identical on every machine. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DEFAULT_DEPARTMENTS = [
  'Computer Science & Engineering',
  'Electronics & Communication',
  'Mechanical Engineering',
  'Civil Engineering',
  'Biotechnology',
  'Management Studies',
];

export const DEFAULT_WEIGHTS = {
  q1: 10, q2: 8, q3: 6, q4: 4, otherJournal: 3,
  book: 8, chapter: 4, confPaper: 3, techReport: 2,
  grantSanctioned: 10, grantPerLakh: 0.5, seedMoney: 3,
  fdpAttended: 2, fdpOrganised: 4, fdpResource: 3,
  confPresented: 3, confInvited: 4, confChair: 2, confAttended: 1, confOrganised: 4,
  ...AWARD_WEIGHT_DEFAULTS,
  ...IP_WEIGHT_DEFAULTS,
};

/** Placeholder labels: A, B, ... Z, AA, AB, ... (still used to sort such labels like spreadsheet columns). */
export const letterLabel = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : letterLabel(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

/**
 * Sample faculty get generic placeholder names in the style of "John Doe", alternating men and women, so the demo reads
 * like a real institution without naming anyone real. Each institution starts at the top of both lists; emails are
 * first.last@ the institution's domain.
 */
const MEN = ['John Doe', 'Richard Roe', 'John Smith', 'Robert Miles', 'Michael Grant', 'David Clarke', 'William Hayes', 'Thomas Reed', 'Daniel Moore', 'Mark Turner',
  'Paul Bennett', 'Steven Ward', 'Andrew Collins', 'Peter Lane', 'George Hall', 'Brian Foster', 'Kevin Marsh', 'Edward Price', 'Samuel Gray', 'Joseph Webb'];
const WOMEN = ['Jane Doe', 'Mary Major', 'Jane Smith', 'Emily Rhodes', 'Sarah Mills', 'Laura Bell', 'Anna Price', 'Emma Hart', 'Grace Hill', 'Linda Park',
  'Susan Gray', 'Helen Shaw', 'Julia Ross', 'Karen Wells', 'Nina Brooks', 'Olivia Grant', 'Rachel Adams', 'Claire Dawson', 'Alice Morgan', 'Lucy Fletcher'];
/** The n-th faculty member's placeholder name and gender. Past the end of the lists, a number keeps names unique. */
export function placeholderName(n: number): { name: string; female: boolean } {
  const female = n % 2 === 1, list = female ? WOMEN : MEN, i = Math.floor(n / 2);
  return { name: list[i % list.length] + (i >= list.length ? ` ${Math.floor(i / list.length) + 1}` : ''), female };
}
const emailLocal = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');

// Co-authors (other students, external researchers). Same lengths as the lists they replace, so the random sequence
// (and all other sample data) is unchanged.
const FIRST = ['Alex', 'Blake', 'Casey', 'Dana', 'Eli', 'Finn', 'Gabriel', 'Hannah', 'Ivy', 'Jack', 'Kai', 'Leo', 'Maya', 'Noah', 'Owen', 'Quinn', 'Riley', 'Sam', 'Tara',
  'Uma', 'Victor', 'Wendy', 'Xavier', 'Yara', 'Zoe', 'Aaron', 'Bella', 'Caleb', 'Diana', 'Ethan', 'Fiona', 'Gavin', 'Hazel', 'Isaac', 'Jasmine', 'Kyle', 'Lily', 'Miles'];
const LAST = ['Archer', 'Baker', 'Carter', 'Dixon', 'Ellis', 'Fisher', 'Gibson', 'Harper', 'Irving', 'Jensen', 'Knight', 'Lawson', 'Mason', 'Nolan', 'Owens', 'Parker',
  'Quincy', 'Russell', 'Spencer', 'Tucker'];
const DESIGNATIONS = ['Professor', 'Associate Professor', 'Associate Professor', 'Assistant Professor', 'Assistant Professor', 'Assistant Professor'];

const TOPICS: Record<string, string[]> = {
  'Computer Science & Engineering': ['deep reinforcement learning based task scheduling', 'federated learning for healthcare data', 'graph neural networks for fraud detection', 'edge computing offloading', 'transformer models for code summarisation', 'privacy-preserving data mining'],
  'Electronics & Communication': ['low-power VLSI design', 'MIMO antenna arrays for 5G', 'IoT sensor networks', 'signal denoising with wavelets', 'FPGA accelerators for CNNs', 'RF energy harvesting'],
  'Mechanical Engineering': ['additive manufacturing of titanium alloys', 'heat transfer in nanofluids', 'composite material fatigue', 'robotic gripper design', 'CFD analysis of turbine blades', 'tribology of coated surfaces'],
  'Civil Engineering': ['self-healing concrete', 'seismic retrofitting of RC frames', 'groundwater quality modelling', 'sustainable pavement materials', 'traffic flow prediction', 'geopolymer binders'],
  Biotechnology: ['microbial biofilm inhibition', 'CRISPR-based gene editing', 'plant secondary metabolites', 'bioremediation of heavy metals', 'nanoparticle drug delivery', 'enzyme immobilisation'],
  'Management Studies': ['consumer behaviour in digital markets', 'supply chain resilience', 'ESG disclosure and firm value', 'HR analytics adoption', 'microfinance and women entrepreneurship', 'fintech adoption in rural India'],
  Physics: ['perovskite solar cells', 'quantum dots for photonics', 'thin film magnetism', 'gravitational wave data analysis', 'plasma diagnostics', 'superconducting qubits'],
  Chemistry: ['green synthesis of nanoparticles', 'metal-organic frameworks for CO2 capture', 'electrochemical sensors', 'polymer electrolytes', 'catalytic hydrogenation', 'natural product isolation'],
  Mathematics: ['fractional differential equations', 'graph colouring algorithms', 'stochastic optimisation', 'fuzzy decision models', 'numerical PDE solvers', 'cryptographic number theory'],
  Commerce: ['GST compliance among MSMEs', 'digital payments adoption', 'corporate governance and audit quality', 'behavioural finance of retail investors', 'CSR spending outcomes', 'tax reform and investment'],
  'English Literature': ['postcolonial Indian fiction', 'ecocriticism in regional poetry', 'translation studies', 'digital humanities methods', 'gender in diaspora narratives', 'English language teaching with technology'],
};
const GENERIC_TOPICS = ['interdisciplinary research methods', 'curriculum innovation', 'sustainable development goals', 'data-driven decision making', 'community engagement', 'technology-enabled learning'];
const topicsOf = (dept: string) => TOPICS[dept] ?? GENERIC_TOPICS;
const PREFIX = ['A novel approach to', 'An efficient framework for', 'Experimental study of', 'A comparative analysis of', 'Towards scalable', 'Investigating', 'Optimised'];
const JOURNALS = [
  ['Scientific Reports', '20452322', 'Scopus + WoS', 'Q1', 4.6], ['IEEE Access', '21693536', 'Scopus + WoS', 'Q1', 3.9],
  ['Journal of Supercomputing', '09208542', 'Scopus + WoS', 'Q2', 2.5], ['Materials Today: Proceedings', '22147853', 'Scopus', 'NA', 0],
  ['Heliyon', '24058440', 'Scopus + WoS', 'Q1', 4.0], ['Cluster Computing', '13867857', 'Scopus + WoS', 'Q2', 4.4],
  ['International Journal of Engineering Research', '23194847', 'UGC CARE', 'NA', 0], ['Journal of Cleaner Production', '09596526', 'Scopus + WoS', 'Q1', 9.7],
  ['Wireless Personal Communications', '09296212', 'Scopus + WoS', 'Q3', 2.2], ['Indian Journal of Marketing', '09732896', 'Scopus', 'Q4', 0],
  ['Construction and Building Materials', '09500618', 'Scopus + WoS', 'Q1', 7.4], ['3 Biotech', '2190572X', 'Scopus + WoS', 'Q2', 2.6],
  ['Journal of Physics: Conference Series', '17426588', 'Scopus', 'Q4', 0], ['Asian Journal of Management', '09765328', 'Not Indexed', 'NA', 0],
] as const;
const AGENCIES = [['DST-SERB', 'Central Government'], ['DBT', 'Central Government'], ['AICTE', 'Central Government'], ['ICSSR', 'Central Government'],
  ['ISRO', 'Central Government'], ['Karnataka State Council for S&T', 'State Government'], ['Bosch India', 'Industry'], ['Infosys Foundation', 'Private Foundation'],
  ['Royal Society (UK)', 'International Agency'], ['DRDO', 'Central Government']] as const;
const FDP_TITLES = ['Outcome Based Education and NBA Accreditation', 'Machine Learning with Python', 'Research Methodology and Scientific Writing',
  'Innovative Pedagogy for Engineering Educators', 'IPR and Patent Filing', 'Data Analytics using R', 'Quantum Computing Fundamentals',
  'Sustainable Construction Practices', 'Advanced Characterisation Techniques', 'Case Method Teaching', 'NEP 2020 Implementation',
  'Cloud Computing with AWS', 'Bioinformatics Tools', 'Academic Leadership', 'Universal Human Values'];
const FDP_ORGS = ['AICTE ATAL Academy', 'NITTTR Chennai', 'IIT Madras', 'IISc Bengaluru', 'NPTEL', 'IIT Bombay', 'Internal (IQAC)', 'NIT Surathkal', 'IIM Bangalore'];
const CONFS = [['International Conference on Computing and Communication Systems', 'India', 'International'],
  ['IEEE International Conference on Electronics, Computing and Communication', 'India', 'International'],
  ['National Conference on Advances in Mechanical Engineering', 'India', 'National'],
  ['International Conference on Sustainable Infrastructure', 'Singapore', 'International'],
  ['Asia Pacific Biotech Congress', 'Malaysia', 'International'], ['National Management Research Conclave', 'India', 'National'],
  ['International Conference on Machine Learning and Data Engineering', 'Germany', 'International'],
  ['National Symposium on Emerging Trends in Engineering', 'India', 'National'], ['ACM India Joint Conference', 'India', 'National']] as const;
const VENUES = ['Bengaluru', 'Chennai', 'Mumbai', 'Hyderabad', 'Pune', 'New Delhi', 'Kochi', 'Mangaluru'];
/** Made-up companies for the sample industry projects, with their sector. */
const SAMPLE_COMPANIES: [string, string][] = [['Apex Robotics Pvt Ltd', 'Manufacturing'], ['Nimbus Software Solutions', 'Information Technology'], ['GreenGrid Energy Ltd', 'Energy'],
  ['Medivance Healthcare', 'Healthcare'], ['Coastal Cements Ltd', 'Construction'], ['Vertex Automotive Components', 'Automotive'], ['AgriSense Technologies', 'Agriculture'],
  ['BlueWave Telecom', 'Telecommunications'], ['Helix Biologics', 'Biotechnology'], ['Sterling Pharma Labs', 'Pharmaceuticals'], ['Quantel Electronics', 'Electronics'], ['Ledgerline Fintech', 'Finance']];
const INSTITUTIONS = ['PQR University', 'LMN Institute of Technology', 'DEF University', 'GHI Institute of Science', 'JKL University', 'STU University', 'VWX Institute', 'RST University'];
/** Country of each placeholder partner institution (used for external co-authors on the collaboration map). */
const COUNTRY_OF: Record<string, string> = { 'PQR University': 'India', 'LMN Institute of Technology': 'Germany', 'DEF University': 'Australia', 'GHI Institute of Science': 'Japan', 'JKL University': 'United States', 'STU University': 'United Kingdom', 'VWX Institute': 'Canada', 'RST University': 'Singapore' };

/**
 * SDGs a profile's own research-interest text speaks to, by plain keyword rules. Used to fill the sample profiles
 * from what they already say; it never picks goals at random. Faculty correct or extend them in Edit Profile.
 */
const SDG_RULES: [number, RegExp][] = [
  [3, /health|drug|biofilm|gene editing|crispr|medic/i],
  [4, /education|teaching|curriculum|pedagog/i],
  [5, /gender|women/i],
  [6, /water/i],
  [7, /energy|solar|hydrogenation|electrolyte/i],
  [8, /fintech|microfinance|entrepreneur|payments|msme|hr analytics/i],
  [9, /iot|5g|vlsi|fpga|edge computing|manufacturing|robotic|neural|scheduling|qubit|infrastructure/i],
  [10, /rural|diaspora|postcolonial|inclusion/i],
  [11, /concrete|pavement|traffic|seismic|cities/i],
  [12, /green synthesis|esg|csr|supply chain|bioremediation|sustainable|consumer behaviour/i],
  [13, /climate|co2|carbon|geopolymer/i],
  [15, /plant|ecocriticism|heavy metals|biodiversity/i],
  [16, /fraud|privacy|governance|audit|tax|cryptograph/i],
  [17, /community engagement|partnership/i],
];
export const sdgsFromText = (text: string) => SDG_RULES.filter(([, re]) => re.test(text)).map(([n]) => n);

export const SAMPLE_INSTITUTION = 'ABC Institute of Technology';

export interface SeedOptions {
  name: string;
  tagline: string;
  emailDomain: string;
  seed: number;
  departments: string[];
  /** Faculty per department, in department order. */
  sizes: number[];
  /** A university's schools, each holding some of the departments (none for an institute). */
  schools?: School[];
  reviewerName: string;
}

export const DEFAULT_SEED: SeedOptions = {
  name: SAMPLE_INSTITUTION, tagline: 'Faculty Research & Development Portal', emailDomain: 'abc.edu.in', seed: 20261104,
  departments: DEFAULT_DEPARTMENTS, sizes: [8, 7, 6, 5, 5, 5], reviewerName: 'Office of Research',
};

/** Builds one institution's sample data. Deterministic for a given seed. */
export function createSeed(opts: SeedOptions = DEFAULT_SEED): DB {
  const rnd = mulberry32(opts.seed);
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)];
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pad = (n: number) => String(n).padStart(2, '0');
  // Data runs up to the end of October 2026.
  const dateIn = (year: number, monthFrom = 1, monthTo = 12) => {
    let m = int(monthFrom, monthTo);
    if (year === 2026 && m > 10) m = int(1, 10);
    return `${year}-${pad(m)}-${pad(int(1, 28))}`;
  };
  const addDays = (iso: string, d: number) => {
    const t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10);
  };
  let seq = 1000;
  const nextId = (p: string) => `${p}${++seq}`;

  const INST = opts.name;
  const faculty: Faculty[] = [];
  const biodata: Biodata[] = [];
  let n = 0;
  opts.departments.forEach((dept, di) => {
    const count = opts.sizes[di] ?? 4;
    const T = topicsOf(dept);
    for (let i = 0; i < count; i++) {
      const person = placeholderName(n);
      const designation = i === 0 ? 'Professor' : pick(DESIGNATIONS);
      const id = `EMP${1001 + n}`;
      const joinYear = int(2008, 2022);
      faculty.push({
        // The title matches the name; the random draws stay as they were so the rest of the sample data is unchanged.
        id, title: designation === 'Assistant Professor' && rnd() < 0.3 ? (rnd(), person.female ? 'Ms.' : 'Mr.') : 'Dr.',
        name: person.name, designation, department: dept,
        email: `${emailLocal(person.name)}@${opts.emailDomain}`,
        phone: `98${int(10000000, 99999999)}`, joiningDate: `${joinYear}-${pad(int(1, 12))}-01`,
        orcid: `0000-000${int(1, 3)}-${int(1000, 9999)}-${int(1000, 9999)}`,
        scopusId: `${int(55000000000, 59999999999)}`, active: true,
      });
      const complete = rnd();
      biodata.push({
        facultyId: id,
        dob: complete > 0.2 ? `${int(1970, 1992)}-${pad(int(1, 12))}-${pad(int(1, 28))}` : '',
        gender: complete > 0.15 ? (rnd(), person.female ? 'Female' : 'Male') : '',
        address: complete > 0.35 ? `${int(1, 200)}, ${pick(['MG Road', 'Station Road', 'Lake View', 'Temple Street'])}, ${pick(VENUES)}` : '',
        summary: complete > 0.3 ? `${designation} in ${dept} with interests in ${T[0]} and ${T[1]}.` : '',
        researchInterests: complete > 0.25 ? `${T[int(0, 5)]}; ${T[int(0, 5)]}` : '',
        googleScholar: '', // a real profile URL is added by the faculty member; never a made-up link
        phdGuided: designation === 'Professor' ? int(2, 9) : designation === 'Associate Professor' ? int(0, 3) : 0,
        phdOngoing: designation === 'Assistant Professor' ? int(0, 1) : int(1, 5),
        qualifications: [
          { degree: 'B.E./B.Tech', specialization: dept, institution: pick(INSTITUTIONS), year: String(joinYear - int(8, 14)) },
          ...(complete > 0.2 ? [{ degree: 'M.Tech/M.Sc/MBA', specialization: T[0], institution: pick(INSTITUTIONS), year: String(joinYear - int(4, 7)) }] : []),
          ...(designation !== 'Assistant Professor' || rnd() < 0.4 ? [{ degree: 'Ph.D.', specialization: T[int(0, 5)], institution: pick(INSTITUTIONS), year: String(joinYear + int(-2, 4)) }] : []),
        ],
        experience: [{ organisation: INST, designation, from: `${joinYear}`, to: 'Present' },
          ...(rnd() < 0.6 ? [{ organisation: pick(['Infosys', 'Wipro', 'Anna University', 'VIT Vellore', 'TCS Research']), designation: pick(['Engineer', 'Lecturer', 'Research Associate']), from: String(joinYear - int(2, 6)), to: String(joinYear) }] : [])],
        awards: rnd() < 0.4 ? [{ title: pick(['Best Teacher Award', 'Young Scientist Award', 'Best Paper Award', 'Research Excellence Award']), by: pick(['Institution', 'IEEE', 'ISTE', 'DST']), year: String(int(2018, 2025)) }] : [],
        memberships: rnd() < 0.6 ? [{ body: pick(['IEEE', 'ISTE', 'IEI', 'ACM', 'AIMA', 'BRSI']), type: pick(['Member', 'Senior Member', 'Life Member']), since: String(int(2010, 2023)) }] : [],
        // Researcher-profile fields. No photograph and no Google Scholar metrics: those are never invented.
        expertise: complete > 0.3 ? `${T[0]}; ${T[1]}` : '', keywords: '', sdgs: [], photo: '',
        scholar: { citations: null, hIndex: null, i10Index: null, updatedAt: '', updatedBy: '' },
        primaryInterest: '', highlights: [], teaching: [], supervision: [], availableToSupervise: false, availableForMedia: false, engagement: [], media: [], office: '', links: { ...EMPTY_LINKS },
        updatedAt: '2026-06-01T10:00:00.000Z',
      });
      const b = biodata[biodata.length - 1];
      b.sdgs = sdgsFromText(`${b.researchInterests}; ${b.expertise}`);
      n++;
    }
  });

  // Per-person activity level drives realistic spread (some very active, a few inactive).
  const activity = new Map(faculty.map((f) => [f.id, f.designation === 'Professor' ? 0.8 + rnd() * 0.6 : rnd() < 0.15 ? 0.1 : 0.3 + rnd() * 0.8]));
  const peer = (f: Faculty) => faculty.filter((x) => x.department === f.department && x.id !== f.id);
  const facultyAuthor = (f: Faculty): Author => ({ kind: 'Faculty', code: f.id, name: `${f.title} ${f.name}`, institution: INST, department: f.department, email: f.email });

  // The review workflow, as it would have happened: who did what and when, with the Office of Research's comments
  // and the faculty member's replies. Nothing is dated after the day the sample data stops (TODAY).
  const TODAY = '2026-11-10';
  const CHANGES: Record<string, string[]> = {
    PUB: ['Please attach the full-text PDF and check the DOI.', 'The quartile does not match the journal\'s SJR listing for that year; please correct it.', 'List the co-authors in the order they appear on the paper.'],
    GRT: ['Attach the proposal acknowledgement from the agency.', 'Investigator shares must match the proposal document.'],
    SM: ['Add a short budget breakup to the abstract.'],
    FDP: ['Upload the participation certificate.', 'The dates do not match the certificate; please correct them.'],
    CNF: ['Upload the certificate of presentation.', 'Add the proceedings details (publisher and ISBN).'],
    AWD: ['Attach the award certificate or the official announcement.'],
    IPR: ['Attach the filing receipt with the application number visible.'],
    STU: ['Attach the supervision allotment or project approval letter.', 'Add the student\'s enrolment number.'],
    IND: ['Attach the signed MoU or work order.', 'The project value does not match the work order; please correct it.'],
  };
  const REPLIES = ['Corrected as suggested; the document is attached.', 'Updated the details and attached the certificate.', 'Done. Please check the revised entry.'];
  const REJECTIONS = ['Duplicate of an existing entry.', 'Outside the reporting period of the institution.'];
  const statusFor = (iso: string): Status => {
    // Older records are settled; recent ones are spread over every stage of the workflow.
    if (iso < '2026-07-01') return rnd() < 0.94 ? 'Approved' : rnd() < 0.5 ? 'Rejected' : 'Approved';
    const r = rnd();
    return r < 0.42 ? 'Approved' : r < 0.6 ? 'Submitted' : r < 0.72 ? 'UnderReview' : r < 0.82 ? 'Rework' : r < 0.92 ? 'Draft' : 'Rejected';
  };
  const historyFor = (status: Status, owner: Faculty, at: string, prefix: string): HistoryItem[] => {
    let day = at;
    const step = (min: number, max: number) => { const next = addDays(day, int(min, max)); day = next > TODAY ? TODAY : next; return day; };
    const h: HistoryItem[] = [{ at: `${at}T09:00:00.000Z`, by: owner.name, action: 'Created' }];
    if (status === 'Draft') return h;
    const office = (action: string, remark?: string) => h.push({ at: `${step(1, 5)}T11:00:00.000Z`, by: opts.reviewerName, action, ...(remark ? { remark } : {}) });
    const faculty = (action: string, remark?: string) => h.push({ at: `${step(1, 4)}T10:00:00.000Z`, by: owner.name, action, ...(remark ? { remark } : {}) });
    faculty('Submitted');
    // One round of changes for some entries: returned with a comment, corrected, and sent back in.
    const corrected = status === 'Rework' || (status === 'Approved' && rnd() < 0.15) || ((status === 'Submitted' || status === 'UnderReview') && rnd() < 0.3);
    if (corrected) {
      office('Review started');
      office('Returned for correction', pick(CHANGES[prefix]));
      if (status === 'Rework') return h;
      faculty('Edited');
      const reply = rnd() < 0.6 ? pick(REPLIES) : undefined;
      h.push({ at: h[h.length - 1].at.replace('T10:00', 'T10:30'), by: owner.name, action: 'Resubmitted', ...(reply ? { remark: reply } : {}) });
    }
    if (status === 'Submitted') return h;
    office('Review started');
    if (status === 'Approved') office('Approved');
    if (status === 'Rejected') office('Rejected', pick(REJECTIONS));
    return h;
  };
  const base = (owner: Faculty, at: string, prefix: string) => {
    const status = statusFor(at);
    const last = historyFor(status, owner, at, prefix);
    return { id: '', facultyId: owner.id, status, createdAt: `${at}T09:00:00.000Z`, updatedAt: last[last.length - 1].at, history: last };
  };

  const publications: Publication[] = [];
  const grants: Grant[] = [];
  const seedMoney: SeedMoney[] = [];
  const fdps: Fdp[] = [];
  const conferences: Conference[] = [];

  for (const f of faculty) {
    const a = activity.get(f.id)!;
    for (const year of [2021, 2022, 2023, 2024, 2025, 2026]) {
      const growth = 0.8 + (year - 2021) * 0.08;
      // Publications
      const pubs = Math.round((rnd() * 4 + 0.3) * a * growth * (year === 2026 ? 0.8 : 1));
      for (let k = 0; k < pubs; k++) {
        const at = dateIn(year);
        const r = rnd();
        const entryType = r < 0.68 ? 'Journal Article' : r < 0.86 ? 'Conference Paper' : r < 0.94 ? 'Book Chapter' : r < 0.98 ? 'Book' : 'Technical Report';
        const j = pick(JOURNALS);
        const authors: Author[] = [facultyAuthor(f)];
        const ps = peer(f);
        if (ps.length && rnd() < 0.55) authors.push(facultyAuthor(pick(ps)));
        if (rnd() < 0.45) authors.push({ kind: 'Student', code: `STU${int(220000, 239999)}`, name: `${pick(FIRST)} ${pick(LAST)}`, institution: INST, department: f.department, email: '' });
        if (rnd() < 0.35) authors.push({ kind: 'External', code: '', name: `${pick(FIRST)} ${pick(LAST)}`, institution: pick(INSTITUTIONS), department: '', email: '' });
        const ext = authors[authors.length - 1];
        if (ext.kind === 'External') ext.country = COUNTRY_OF[ext.institution];
        const isJournal = entryType === 'Journal Article';
        const p: Publication = {
          ...base(f, at, 'PUB'), id: nextId('PUB'), entryType,
          category: isJournal ? (rnd() < 0.85 ? 'Research Article' : 'Review Article') : 'Research Article',
          title: `${pick(PREFIX)} ${pick(topicsOf(f.department))}`.replace(/^./, (c) => c.toUpperCase()),
          doi: `https://doi.org/10.${int(1000, 9999)}/${f.id.toLowerCase()}-${year}-${k}`,
          month: MONTHS[Number(at.slice(5, 7)) - 1], year,
          issn: isJournal ? j[1] : '',
          venue: isJournal ? j[0] : entryType === 'Conference Paper' ? pick(CONFS)[0] : pick(['Springer', 'Elsevier', 'CRC Press', 'Wiley', 'IGI Global']),
          indexing: isJournal ? j[2] : entryType === 'Conference Paper' ? (rnd() < 0.6 ? 'Scopus' : 'Not Indexed') : rnd() < 0.5 ? 'Scopus' : 'Not Indexed',
          quartile: isJournal ? j[3] : 'NA', impactFactor: isJournal ? j[4] : 0,
          erfRelated: rnd() < 0.1, projectReference: '', openAccess: rnd() < 0.4, authors,
          pdfName: rnd() < 0.8 ? `${f.id}_${year}_${k}.pdf` : '',
        };
        publications.push(p);
      }
      // Grants (proposals)
      if (rnd() < 0.45 * a) {
        const at = dateIn(year);
        const ag = pick(AGENCIES);
        const applied = int(4, 60) * 100000;
        const settled = at < '2026-01-01';
        const r = rnd();
        const outcome: Grant['outcome'] = !settled ? (r < 0.25 ? 'Ongoing' : 'Applied') : r < 0.45 ? 'Ongoing' : r < 0.6 && year <= 2023 ? 'Completed' : 'Not Sanctioned';
        const sanctioned = outcome === 'Ongoing' || outcome === 'Completed' ? Math.round(applied * (0.6 + rnd() * 0.4) / 1000) * 1000 : 0;
        const ps = peer(f);
        const investigators: Investigator[] = [{ kind: 'Faculty', code: f.id, name: `${f.title} ${f.name}`, role: 'PI', institution: INST, department: f.department, sharePct: 60 }];
        if (ps.length) { const co = pick(ps); investigators.push({ kind: 'Faculty', code: co.id, name: `${co.title} ${co.name}`, role: 'Co-PI', institution: INST, department: co.department, sharePct: 40 }); }
        else investigators[0].sharePct = 100;
        const g: Grant = {
          ...base(f, at, 'GRT'), id: nextId('GRT'), unit: ag[1] === 'International Agency' ? 'International Grant' : ag[1] === 'Industry' ? 'Consultancy' : 'Indian Grant',
          grantType: ag[1] === 'Industry' ? 'Industry Sponsored' : pick(['Research Project', 'Research Project', 'Infrastructure', 'Fellowship']),
          utn: `UTN${year}${int(1000, 9999)}`, title: `${pick(PREFIX)} ${pick(topicsOf(f.department))}`.replace(/^./, (c) => c.toUpperCase()),
          description: 'Proposal submitted under the open call for extramural research funding.', callTitle: `${ag[0]} Call ${year}`,
          callSource: pick(['Agency website', 'Research office circular', 'Email from agency']), source: ag[1], agency: ag[0], agencyComment: '',
          appliedDate: at, appliedAmount: applied, durationMonths: pick([12, 24, 36]), erfRelated: rnd() < 0.1, matchingGrant: rnd() < 0.2,
          contactNumber: f.phone, outcome, sanctionDate: sanctioned ? addDays(at, int(60, 200)) : '', sanctionedAmount: sanctioned,
          receivedAmount: sanctioned ? Math.round(sanctioned * (outcome === 'Completed' ? 1 : 0.3 + rnd() * 0.5) / 1000) * 1000 : 0,
          investigators, enclosures: ['Proposal.pdf', 'Endorsement_Letter.pdf'], otherRemarks: '',
        };
        if (g.sanctionDate > '2026-10-31') g.sanctionDate = '2026-10-31';
        // A sanctioned project whose term has run out is Completed and fully paid; the rest are still Ongoing.
        if (g.outcome === 'Ongoing' && addDays(g.sanctionDate, g.durationMonths * 30) < '2026-11-01') Object.assign(g, { outcome: 'Completed', receivedAmount: g.sanctionedAmount });
        // The funding outcome is recorded by the Office of Research after the entry is approved; until then it is Applied.
        if (g.status !== 'Approved') Object.assign(g, { outcome: 'Applied', sanctionDate: '', sanctionedAmount: 0, receivedAmount: 0 });
        grants.push(g);
      }
      // Seed money
      if (year >= 2023 && rnd() < 0.2 * a) {
        const at = dateIn(year);
        const req = int(1, 5) * 50000;
        const sm: SeedMoney = {
          ...base(f, at, 'SM'), id: nextId('SM'), appliedDate: at, category: 'Faculty',
          title: `Pilot study on ${pick(topicsOf(f.department))}`, abstract: 'Preliminary work to generate data for an extramural proposal.',
          requestedAmount: req, sanctionedAmount: 0,
          investigators: [{ kind: 'Faculty', code: f.id, name: `${f.title} ${f.name}`, role: 'PI', institution: INST, department: f.department, sharePct: 100 }],
        };
        if (sm.status === 'Approved') sm.sanctionedAmount = Math.round(req * (0.7 + rnd() * 0.3) / 1000) * 1000;
        seedMoney.push(sm);
      }
      // FDPs
      const fdpCount = Math.round(rnd() * 3 * (0.4 + a * 0.7) * (year === 2026 ? 0.8 : 1));
      for (let k = 0; k < fdpCount; k++) {
        const at = dateIn(year);
        const days = pick([1, 2, 3, 5, 5, 6, 10]);
        const role = rnd() < 0.8 ? 'Attended' : rnd() < 0.5 ? 'Organised' : 'Resource Person';
        fdps.push({
          ...base(f, at, 'FDP'), id: nextId('FDP'), role, programmeType: pick(['FDP', 'FDP', 'Workshop', 'STTP', 'Online Course (MOOC)', 'Refresher Course']),
          title: pick(FDP_TITLES), organiser: role === 'Organised' ? 'Internal (IQAC)' : pick(FDP_ORGS), sponsoredBy: pick(['AICTE', 'Self', 'Institution', 'ISTE', '']),
          mode: pick(['Offline', 'Online', 'Online', 'Hybrid']), level: pick(['Institutional', 'National', 'National', 'International', 'State']),
          fromDate: at, toDate: addDays(at, days - 1), hours: days * 6, outcome: 'Applied the learning in course delivery and lab sessions.',
          certificateName: rnd() < 0.85 ? `FDP_${f.id}_${year}_${k}.pdf` : '',
        });
      }
      // Conferences
      const confCount = Math.round(rnd() * 2.2 * a * (year === 2026 ? 0.8 : 1));
      for (let k = 0; k < confCount; k++) {
        const at = dateIn(year);
        const c = pick(CONFS);
        const r = rnd();
        const participation = r < 0.5 ? 'Paper Presented' : r < 0.6 ? 'Poster Presented' : r < 0.7 ? 'Invited Talk / Keynote' : r < 0.78 ? 'Session Chair' : r < 0.94 ? 'Attended' : 'Organised';
        const abroad = c[1] !== 'India';
        const fee = abroad ? int(25, 60) * 1000 : int(3, 12) * 1000;
        const funding = rnd() < 0.6 ? 'Institution' : rnd() < 0.7 ? 'Self' : 'External Agency';
        conferences.push({
          ...base(f, at, 'CNF'), id: nextId('CNF'), participation, conferenceName: c[0],
          paperTitle: participation.includes('Presented') ? `${pick(PREFIX)} ${pick(topicsOf(f.department))}` : '',
          organiser: pick(['IEEE', 'Springer', 'ACM', 'NIT Surathkal', 'IIT Bombay', 'Anna University']), venue: abroad ? c[1] : pick(VENUES),
          country: c[1], level: c[2], mode: pick(['Offline', 'Offline', 'Online', 'Hybrid']), fromDate: at, toDate: addDays(at, int(1, 2)),
          proceedingsIndexed: participation.includes('Presented') ? pick(['Scopus', 'Scopus', 'Web of Science', 'Not Indexed']) : 'NA',
          funding, registrationFee: fee, amountClaimed: funding === 'Institution' ? fee + (abroad ? int(40, 90) * 1000 : int(2, 10) * 1000) : 0,
          award: participation === 'Paper Presented' && rnd() < 0.08 ? 'Best Paper Award' : '', certificateName: `CONF_${f.id}_${year}_${k}.pdf`,
          organisingRole: '', sponsoredBy: '', sponsorAmount: 0, participants: 0, papersPresented: 0, reportName: '',
        });
        // A conference the faculty member conducted: hosted here, with the organiser details (no random draws, so the
        // rest of the sample data stays the same).
        if (participation === 'Organised') {
          const n = conferences.length;
          Object.assign(conferences[n - 1], {
            organiser: INST, venue: VENUES[n % VENUES.length], country: 'India', funding: 'Institution', registrationFee: 0, amountClaimed: 0, certificateName: '',
            organisingRole: CONDUCT_ROLES[n % CONDUCT_ROLES.length], sponsoredBy: ['AICTE', 'DST-SERB', 'IEEE', 'ANRF', 'Institution'][n % 5],
            sponsorAmount: [150000, 250000, 100000, 300000, 0][n % 5], participants: 80 + (n * 37) % 220, papersPresented: 20 + (n * 13) % 90,
            reportName: `CONF_REPORT_${f.id}_${year}.pdf`,
          });
        }
      }
    }
  }

  // Honours & Awards. Generated after everything else so the earlier sample data stays the same.
  // Awards first noted in profiles become workflow records, and active researchers get a few more.
  const LEVEL_OF: Record<string, string> = { Institution: 'Institutional', IEEE: 'International', ISTE: 'National', DST: 'National' };
  const CATEGORY_OF: Record<string, string> = { 'Best Paper Award': 'Best Paper / Presentation', 'Best Teacher Award': 'Award', 'Young Scientist Award': 'Award', 'Research Excellence Award': 'Award' };
  const EXTRA: [string, string, string, string][] = [
    ['Fellow of the Institution of Engineers (FIE)', 'Fellowship of a Learned Society', 'Institution of Engineers (India)', 'National'],
    ['Senior Member, IEEE', 'Academic or Editorial Recognition', 'IEEE', 'International'],
    ['Outstanding Reviewer Award', 'Academic or Editorial Recognition', 'Elsevier', 'International'],
    ['SERB International Travel Support', 'Scholarship / Travel Grant', 'SERB, DST', 'National'],
    ['State Award for Excellence in Teaching', 'Honour / Distinction', 'State Council of Higher Education', 'State'],
    ['Best Faculty Researcher', 'Award', INST, 'Institutional'],
  ];
  const awards: Honour[] = [];
  const addAward = (f: Faculty, at: string, title: string, category: string, awardedBy: string, level: string) => {
    awards.push({
      ...base(f, at, 'AWD'), id: nextId('AWD'), category, title, awardedBy, level, awardDate: at,
      citation: `In recognition of contributions to ${topicsOf(f.department)[0].toLowerCase()}.`, prizeAmount: level === 'Institutional' ? 0 : pick([0, 0, 10000, 25000, 50000]),
      certificateName: `AWARD_${f.id}_${at.slice(0, 4)}.pdf`,
      // About a third of awards come with photos of the occasion (sample file names; no picture is stored for them).
      photos: awards.length % 3 === 0 ? [`AWARD_${f.id}_${at.slice(0, 4)}_stage.jpg`, ...(awards.length % 2 === 0 ? [`AWARD_${f.id}_${at.slice(0, 4)}_group.jpg`] : [])] : [],
    });
  };
  for (const b of biodata) {
    const f = faculty.find((x) => x.id === b.facultyId)!;
    for (const a of b.awards) addAward(f, `${a.year}-${pick(['02', '04', '08', '11'])}-15`, a.title, CATEGORY_OF[a.title] ?? 'Award', a.by === 'Institution' ? INST : a.by, LEVEL_OF[a.by] ?? 'National');
    b.awards = [];
  }
  for (const f of faculty) {
    if (rnd() < (activity.get(f.id)! > 0.9 ? 0.6 : 0.2)) {
      const [title, category, by, level] = pick(EXTRA);
      addAward(f, dateIn(pick([2023, 2024, 2025, 2026]), 1, 9), title, category, by, level);
    }
  }
  awards.sort((a, z) => a.awardDate.localeCompare(z.awardDate));

  // Intellectual property: patents for the more active researchers, then designs, copyrights for software and course material, and trademarks.
  const ipr: IntellectualProperty[] = [];
  const IP_OFFICE: Record<string, string> = { Patent: 'Indian Patent Office', Design: 'Indian Patent Office (Designs)', Copyright: 'Copyright Office, India', Trademark: 'Trade Marks Registry, India' };
  for (const f of faculty) {
    const a = activity.get(f.id)!;
    const n = a > 0.9 ? int(1, 3) : a > 0.6 ? (rnd() < 0.5 ? 1 : 0) : rnd() < 0.15 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const roll = rnd();
      const ipType = roll < 0.6 ? 'Patent' : roll < 0.7 ? 'Design' : roll < 0.9 ? 'Copyright' : 'Trademark';
      const filed = dateIn(pick([2020, 2021, 2022, 2023, 2024, 2025, 2026]));
      const age = 2026 - Number(filed.slice(0, 4));
      const stage = ipType === 'Patent' ? (age >= 4 ? 'Granted / Registered' : age >= 2 ? 'Published' : 'Filed') : age >= 1 ? 'Granted / Registered' : 'Filed';
      const grantYear = Math.min(2026, Number(filed.slice(0, 4)) + (ipType === 'Patent' ? 3 : 1));
      const grantDate = stage === 'Granted / Registered' ? `${grantYear}-${filed.slice(5, 7)}-${filed.slice(8, 10)}` : '';
      const topic = pick(topicsOf(f.department));
      const title = ipType === 'Patent' ? `A system and method for ${topic.toLowerCase()}` : ipType === 'Design' ? `Enclosure design for a ${topic.toLowerCase()} device` : ipType === 'Copyright' ? `${topic}: software and course material` : `${topic.split(' ')[0]}Lab`;
      const no = String(int(100000, 999999));
      const owner = pick(['University', 'University', 'University', 'Joint', 'Individual(s)']);
      const licensed = stage === 'Granted / Registered' && rnd() < 0.2;
      ipr.push({
        ...base(f, filed, 'IPR'), id: nextId('IPR'), ipType, ipTypeOther: '', title, stage,
        description: ipType === 'Patent' ? `An invention in ${topic.toLowerCase()} that improves accuracy at lower cost.` : ipType === 'Design' ? 'The shape and configuration of the device enclosure.' : ipType === 'Copyright' ? 'Source code, documentation and course material.' : 'Name and logo of the research lab.',
        applicationNumber: ipType === 'Patent' ? `${filed.slice(0, 4)}4110${no}` : ipType === 'Design' ? `${int(300000, 420000)}-001` : ipType === 'Copyright' ? `SW-${no}/${filed.slice(0, 4)}` : `${int(4000000, 6999999)}`,
        filingDate: filed, grantDate: grantDate > '2026-10-31' ? '2026-10-31' : grantDate, office: IP_OFFICE[ipType],
        owner, ownerOther: '', funding: rnd() < 0.3 ? pick(['DST', 'SERB', 'AICTE', 'Institution seed money']) : '', licensed, licensee: licensed ? pick(['Bharat Electronics Ltd', 'A regional start-up', 'Tata Consultancy Services']) : '',
        coOwners: owner === 'Joint' ? `Dr. External Collaborator, ${pick(['IIT Madras', 'IISc Bengaluru', 'NIT Karnataka'])}` : '',
        documentName: `IPR_${f.id}_${filed.slice(0, 4)}.pdf`, agreementName: owner === 'Joint' ? `AGREEMENT_${f.id}.pdf` : '', declared: true,
      });
    }
  }
  ipr.sort((a, z) => a.filingDate.localeCompare(z.filingDate));

  // Former faculty: kept for the Office of Research's records, left out of everything current. Nothing of theirs is
  // dated after their last working day, and on colleagues' later work they appear as Ex-Faculty co-authors.
  const FORMER: Record<string, [string, string]> = { EMP1009: ['Retired', '2026-05-31'], EMP1019: ['Resigned', '2025-12-31'], EMP1033: ['Transferred', '2026-03-31'] };
  const lists = { publications, grants, seedMoney, fdps, conferences, awards, ipr } as Record<string, (Publication | Grant | SeedMoney | Fdp | Conference | Honour | IntellectualProperty)[]>;
  for (const f of faculty) {
    const exit = FORMER[f.id];
    if (!exit || opts.departments !== DEFAULT_DEPARTMENTS) continue;
    Object.assign(f, { active: false, exitReason: exit[0], exitDate: exit[1] });
    for (const [k, xs] of Object.entries(lists)) {
      // Their own entries after leaving, or still unfinished when they left, are not part of the record.
      lists[k] = xs.filter((r) => r.facultyId !== f.id || (r.createdAt.slice(0, 10) <= exit[1] && (r.status === 'Approved' || r.status === 'Rejected')));
      for (const r of lists[k]) {
        if (r.createdAt.slice(0, 10) <= exit[1]) continue;
        for (const a of ((r as Publication).authors ?? [])) if (a.kind === 'Faculty' && a.code === f.id) a.kind = 'Ex-Faculty';
        for (const i of ((r as Grant).investigators ?? [])) if (i.kind === 'Faculty' && i.code === f.id) i.kind = 'Ex-Faculty';
      }
    }
  }
  publications.splice(0, publications.length, ...(lists.publications as Publication[]));
  grants.splice(0, grants.length, ...(lists.grants as Grant[]));
  seedMoney.splice(0, seedMoney.length, ...(lists.seedMoney as SeedMoney[]));
  fdps.splice(0, fdps.length, ...(lists.fdps as Fdp[]));
  conferences.splice(0, conferences.length, ...(lists.conferences as Conference[]));
  awards.splice(0, awards.length, ...(lists.awards as Honour[]));
  ipr.splice(0, ipr.length, ...(lists.ipr as IntellectualProperty[]));

  // Expert-finder profile fields, filled last so every record above keeps its values. No links are invented.
  fillSampleExpertProfiles({ faculty, biodata, publications, grants, ipr }, rnd);

  // Student collaborations and industry projects (2026-12-07), generated after everything else so the sample data
  // above stays exactly as it was. Current faculty only; nothing starts after the day the sample data stops.
  const span = (from: string, months: number) => { const d = new Date(`${from}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + months); return d.toISOString().slice(0, 10); };
  const students: StudentCollaboration[] = [];
  const industry: IndustryProject[] = [];
  for (const f of faculty.filter((x) => x.active)) {
    const a = activity.get(f.id)!;
    const nStudents = a > 0.8 ? int(2, 4) : a > 0.5 ? int(1, 2) : rnd() < 0.4 ? 1 : 0;
    for (let k = 0; k < nStudents; k++) {
      const degree = pick(['PhD', 'PhD', 'Masters', 'Masters', 'Masters', 'MPhil']);
      const from = dateIn(pick(degree === 'PhD' ? [2020, 2021, 2022, 2023, 2024, 2025] : [2022, 2023, 2024, 2025, 2026]), 1, 9);
      if (from > TODAY) continue;
      const collaborationType = degree === 'Masters' ? pick(['Thesis / Dissertation', 'Research Project', 'Joint Publication', 'Conference Presentation', 'Competition / Hackathon']) : degree === 'MPhil' ? 'Thesis / Dissertation' : pick(['Thesis / Dissertation', 'Thesis / Dissertation', 'Joint Publication', 'Patent / IP']);
      const thesis = collaborationType === 'Thesis / Dissertation';
      const end = span(from, degree === 'PhD' ? int(42, 60) : degree === 'MPhil' ? 18 : int(6, 20));
      const done = end <= TODAY;
      const paper = collaborationType === 'Joint Publication' ? publications.find((p) => p.facultyId === f.id && p.status === 'Approved' && p.year >= Number(from.slice(0, 4))) : undefined;
      students.push({
        ...base(f, from, 'STU'), id: nextId('STU'),
        studentName: `${pick(FIRST)} ${pick(LAST)}`, enrolmentNumber: `${degree === 'PhD' ? 'PHD' : degree === 'MPhil' ? 'MPH' : 'MT'}${from.slice(0, 4)}${int(100, 999)}`,
        degree, programme: `${degree === 'PhD' ? 'PhD' : degree === 'MPhil' ? 'MPhil' : pick(['M.Tech', 'M.Sc', 'MBA', 'M.E.'])}, ${f.department}`,
        collaborationType, role: thesis ? (rnd() < 0.8 ? 'Supervisor' : 'Co-supervisor') : pick(['Project Guide', 'Co-author / Collaborator', 'Mentor']),
        title: `${pick(PREFIX)} ${pick(topicsOf(f.department))}`.replace(/^./, (c) => c.toUpperCase()),
        fromDate: from, toDate: done ? end : '', workStatus: done ? 'Completed' : 'Ongoing',
        outcome: done ? pick(degree === 'PhD' ? ['Thesis submitted and degree awarded; three journal papers', 'Degree awarded; two Q2 journal papers and a patent filed'] : ['Thesis submitted; one conference paper', 'Best project award at the department expo', 'Paper presented at an IEEE conference', 'Student placed in industry R&D']) : 'Literature review done; first experiments under way.',
        linkedRecords: paper?.id ?? '', documentName: rnd() < 0.6 ? `STUDENT_${f.id}_${from.slice(0, 4)}_${k}.pdf` : '',
      });
    }
    const nIndustry = a > 0.85 ? int(1, 3) : a > 0.55 ? (rnd() < 0.6 ? 1 : 0) : rnd() < 0.12 ? 1 : 0;
    for (let k = 0; k < nIndustry; k++) {
      const [company, sector] = pick(SAMPLE_COMPANIES);
      const projectType = pick(['Consultancy', 'Consultancy', 'Sponsored Research', 'Joint Research', 'Product / Technology Development', 'Testing & Services', 'Training / Internship Programme']);
      const from = dateIn(pick([2021, 2022, 2023, 2024, 2025, 2026]));
      if (from > TODAY) continue;
      const months = projectType === 'Sponsored Research' || projectType === 'Joint Research' || projectType === 'Product / Technology Development' ? int(12, 36) : int(2, 12);
      const end = span(from, months);
      const done = end <= TODAY;
      const amount = projectType === 'Training / Internship Programme' ? int(1, 5) * 50000 : projectType === 'Testing & Services' ? int(1, 6) * 25000 : projectType === 'Consultancy' ? int(2, 15) * 50000 : int(5, 40) * 100000;
      const topic = pick(topicsOf(f.department));
      industry.push({
        ...base(f, from, 'IND'), id: nextId('IND'), company, sector, projectType,
        title: projectType === 'Training / Internship Programme' ? `Industry training on ${topic.toLowerCase()}` : `${pick(PREFIX)} ${topic}`.replace(/^./, (c) => c.toUpperCase()),
        description: `${projectType} with ${company} on ${topic.toLowerCase()}.`,
        role: projectType === 'Consultancy' ? pick(['Consultant', 'Principal Investigator']) : rnd() < 0.7 ? 'Principal Investigator' : pick(['Co-Investigator', 'Team Member']),
        amount, fromDate: from, toDate: done ? end : '', workStatus: done ? 'Completed' : 'Ongoing',
        contactPerson: `${pick(FIRST)} ${pick(LAST)}, ${pick(['R&D Manager', 'CTO', 'Head of Engineering', 'Plant Manager', 'Director, Innovation'])}`,
        outcome: done ? pick(['Prototype delivered and handed over', 'Technical report submitted; a follow-on project is being discussed', 'Process improvement adopted at the plant', 'Twenty students trained; four taken on as interns']) : 'Work in progress; the first milestone is delivered.',
        agreementName: `MOU_${f.id}_${from.slice(0, 4)}_${k}.pdf`,
      });
    }
  }
  students.sort((x, z) => x.fromDate.localeCompare(z.fromDate));
  industry.sort((x, z) => x.fromDate.localeCompare(z.fromDate));

  // Tenure (2026-12-31): UniRise records only work done while a faculty member is at this institution, so the sample
  // data keeps to that too. Done last, so nothing generated above changes. A record dated before its owner joined is
  // dropped; a colleague named on a paper or grant from before they joined is listed as external for it; supervision
  // completed before the joining year is left out of the profile.
  const byId = new Map(faculty.map((f) => [f.id, f]));
  const byKind = { publications, grants, seedMoney, fdps, conferences, awards, ipr, students, industry } as unknown as Record<EntityKind, AnyRecord[]>;
  const dropped = new Set<string>();
  for (const k of Object.keys(byKind) as EntityKind[]) {
    const keep = byKind[k].filter((r) => servedOn(byId.get(r.facultyId), dateOf(k, r), k === 'publications'));
    byKind[k].forEach((r) => { if (!keep.includes(r)) dropped.add(r.id); });
    byKind[k].splice(0, byKind[k].length, ...keep);
  }
  for (const p of publications) for (const x of p.authors) {
    if (x.kind === 'Faculty' && x.code && x.code !== p.facultyId && !servedOn(byId.get(x.code), dateOf('publications', p), true)) Object.assign(x, { kind: 'External', code: '', institution: x.institution || 'Previous institution' });
  }
  for (const g of [...grants, ...seedMoney]) for (const x of g.investigators) {
    if (x.kind === 'Faculty' && x.code && x.code !== g.facultyId && !servedOn(byId.get(x.code), g.appliedDate)) Object.assign(x, { kind: 'External', code: '', institution: x.institution || 'Previous institution' });
  }
  for (const b of biodata) {
    const joined = byId.get(b.facultyId)?.joiningDate.slice(0, 4) ?? '';
    b.highlights = b.highlights.filter((h) => !dropped.has(h.split(':')[1]));
    if (!joined || !b.supervision.length) continue;
    b.supervision = b.supervision.filter((x) => x.status !== 'Completed' || !x.year || x.year >= joined);
    const phd = b.supervision.filter((x) => x.degree === 'PhD');
    if (phd.length) { b.phdGuided = phd.filter((x) => x.status === 'Completed').length; b.phdOngoing = phd.filter((x) => x.status === 'Current').length; }
  }
  for (const x of students) if (x.linkedRecords && dropped.has(x.linkedRecords)) x.linkedRecords = '';

  return {
    version: 1,
    settings: {
      institutionName: INST,
      institutionTagline: opts.tagline,
      departments: [...opts.departments],
      ...(opts.schools?.length ? { schools: opts.schools.map((x) => ({ name: x.name, departments: [...x.departments] })) } : {}),
      academicYearStartMonth: 6,
      seedMoneyWindowOpen: true,
      targets: { publicationsPerFaculty: 2, fdpHoursPerFaculty: 30, conferencesPerFaculty: 1, grantAppliedPerFaculty: 0.5 },
      weights: { ...DEFAULT_WEIGHTS },
    },
    faculty, biodata, publications, grants, seedMoney, fdps, conferences, awards, ipr, students, industry, profileChanges: [],
    notices: [
      { id: 'N1', at: '2026-10-20T09:00:00.000Z', title: 'Seed money window open', body: 'Applications for the Q3 seed money cycle are open until 30 November 2026.' },
      { id: 'N2', at: '2026-10-05T09:00:00.000Z', title: 'Update your profile', body: 'All faculty must complete their profiles before the NAAC peer team visit in January 2027.' },
      { id: 'N3', at: '2026-09-15T09:00:00.000Z', title: 'FDP target', body: 'Each faculty member is expected to complete at least 30 hours of FDP in AY 2026-27.' },
    ],
    seq,
  };
}

/** A brand-new institution: settings and departments only, no people or records yet. */
export function emptyInstitution(name: string, tagline: string, departments: string[]): DB {
  return {
    version: 1,
    settings: {
      institutionName: name, institutionTagline: tagline, departments: [...departments], academicYearStartMonth: 6, seedMoneyWindowOpen: false,
      targets: { publicationsPerFaculty: 2, fdpHoursPerFaculty: 30, conferencesPerFaculty: 1, grantAppliedPerFaculty: 0.5 },
      weights: { ...DEFAULT_WEIGHTS },
    },
    faculty: [], biodata: [], publications: [], grants: [], seedMoney: [], fdps: [], conferences: [], awards: [], ipr: [], students: [], industry: [], profileChanges: [], notices: [], seq: 1000,
  };
}

/** True when a profile already has any expert-finder information (so sample data never overwrites it). */
const hasExpertFields = (b: Biodata) => !!(b.primaryInterest || b.office || b.teaching?.length || b.supervision?.length || b.engagement?.length || b.media?.length || b.highlights?.length);

/**
 * Sample expert-finder profile data: primary interest, teaching, supervision, availability, engagement, media coverage,
 * office and highlights. Used by the demo seed, and by the provisioning tool to fill sample values into an existing
 * demo institution (`onlyEmpty` leaves any profile that already has such information untouched).
 */
export function fillSampleExpertProfiles(parts: Pick<DB, 'faculty' | 'biodata' | 'publications' | 'grants'> & { ipr?: DB['ipr'] }, rnd: () => number, onlyEmpty = false) {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)];
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateIn = (year: number, monthFrom = 1, monthTo = 12) => {
    let m = int(monthFrom, monthTo);
    if (year === 2026 && m > 10) m = int(1, 10);
    return `${year}-${pad(m)}-${pad(int(1, 28))}`;
  };
  const COURSE_WORDS = ['Foundations of', 'Advanced', 'Applied', 'Research Methods in', 'Topics in'];
  const OUTLETS = ['City Daily', 'National Business News', 'Science Weekly', 'Campus Radio', 'Regional Television'];
  const SOCIETIES = ['IEEE', 'ISTE', 'IEI', 'ACM', 'BRSI', 'Indian Science Congress Association'];
  parts.biodata.forEach((b, bi) => {
    if (onlyEmpty && hasExpertFields(b)) return;
    const f = parts.faculty.find((x) => x.id === b.facultyId);
    if (!f) return;
    const T = topicsOf(f.department);
    const senior = f.designation !== 'Assistant Professor';
    b.primaryInterest = T[bi % T.length];
    if (!b.keywords) b.keywords = [T[(bi + 1) % T.length], T[(bi + 2) % T.length]].join(', ');
    const code = f.department.split(/\s|&/).filter(Boolean).map((w) => w[0]).join('').toUpperCase().slice(0, 3);
    b.teaching = Array.from({ length: int(1, 3) }, (_, i) => ({ code: `${code}${int(2, 6)}${pad(int(1, 40))}`, title: `${pick(COURSE_WORDS)} ${T[(bi + i) % T.length]}`, level: i === 0 ? 'Undergraduate' : pick(['Undergraduate', 'Postgraduate', 'Doctoral']) }));
    // One named scholar per Ph.D. counted on the profile, so "Ph.D. guided / ongoing" and the supervision list agree.
    const scholars = (k: number, status: string) => Array.from({ length: k }, (_, i) => ({
      name: `Scholar ${f.name.replace('Faculty ', '')}${status === 'Current' ? '' : 'C'}${i + 1}`, degree: 'PhD', status,
      year: status === 'Current' ? String(int(2022, 2026)) : String(int(2016, 2025)), topic: `${pick(PREFIX)} ${T[(bi + i + 1) % T.length].toLowerCase()}`,
    }));
    b.supervision = [...scholars(b.phdOngoing, 'Current'), ...scholars(b.phdGuided, 'Completed')];
    b.availableToSupervise = senior || rnd() < 0.4;
    b.availableForMedia = rnd() < 0.3;
    b.engagement = [
      ...(f.designation === 'Professor' ? [{ type: 'Editorial board', role: pick(['Associate Editor', 'Editorial Board Member', 'Guest Editor']), organisation: JOURNALS[bi % JOURNALS.length][0] as string, from: String(int(2016, 2024)), to: 'Present' }] : []),
      ...(rnd() < 0.5 ? [{ type: 'Professional society', role: pick(['Section Chair', 'Committee Member', 'Treasurer']), organisation: `${pick(SOCIETIES)} ${pick(['Bangalore Section', 'Karnataka Chapter', 'Student Branch'])}`, ...((from) => ({ from: String(from), to: rnd() < 0.5 ? 'Present' : String(Math.max(from, int(2024, 2026))) }))(int(2018, 2025)) }] : []),
      ...(senior && rnd() < 0.4 ? [{ type: 'Industry / advisory', role: pick(['Technical Advisor', 'Advisory Board Member']), organisation: pick(['A regional start-up incubator', 'An industry consortium', 'A state technology mission']), from: String(int(2019, 2025)), to: 'Present' }] : []),
      ...(f.designation === 'Professor' && rnd() < 0.35 ? [{ type: 'Policy contribution', role: 'Written submission', organisation: pick(['State higher-education council consultation', 'Draft research policy consultation']), from: String(int(2021, 2025)), to: '' }] : []),
    ];
    b.media = rnd() < 0.35 ? Array.from({ length: int(1, 3) }, () => ({ headline: `${pick(['How', 'Why', 'What'])} ${T[int(0, T.length - 1)].toLowerCase()} ${pick(['could change everyday life', 'matters for India', 'is moving from lab to market'])}`, outlet: pick(OUTLETS), date: dateIn(pick([2023, 2024, 2025, 2026])), url: '' })) : [];
    b.office = `Block ${'ABCDE'[bi % 5]} · Room ${int(101, 420)}`;
    const mine = <T extends { id: string; status: string }>(xs: T[], ok: (x: T) => boolean) => xs.filter((x) => x.status === 'Approved' && ok(x));
    b.highlights = [
      ...mine(parts.publications, (p) => p.authors.some((a) => a.code === f.id) && (p.quartile === 'Q1' || p.quartile === 'Q2')).slice(-3).map((p) => `publications:${p.id}`),
      ...mine(parts.ipr ?? [], (x) => x.facultyId === f.id).slice(-1).map((x) => `ipr:${x.id}`),
      ...mine(parts.grants, (g) => g.investigators.some((i) => i.code === f.id) && (g.outcome === 'Ongoing' || g.outcome === 'Completed')).slice(-1).map((g) => `grants:${g.id}`),
    ].slice(0, 4);
  });
}
