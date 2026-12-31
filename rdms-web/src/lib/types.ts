/** The three roles. Every account belongs to one institution, including that institution's Office of Research. */
export type Role = 'office' | 'management' | 'faculty';
export type InstitutionRole = Role;
export type AccountStatus = 'pending' | 'active' | 'rejected' | 'suspended' | 'deactivated';

/**
 * Approval workflow shared by every entry type:
 *   Draft → Submitted → Under Review → Approved (or Rejected)
 *   … Under Review → Changes Requested (Rework) → Resubmitted (Submitted again) → Under Review → Approved
 * Only the faculty member and the Office of Research see anything but Approved.
 */
export type Status = 'Draft' | 'Submitted' | 'UnderReview' | 'Approved' | 'Rework' | 'Rejected';
export const STATUSES: Status[] = ['Draft', 'Submitted', 'UnderReview', 'Rework', 'Approved', 'Rejected'];
/** How each state is named on screen. */
export const STATUS_LABEL: Record<Status, string> = { Draft: 'Draft', Submitted: 'Submitted', UnderReview: 'Under Review', Approved: 'Approved', Rework: 'Changes Requested', Rejected: 'Rejected' };
/** Waiting for the Office of Research (not yet decided). */
export const isAwaitingOffice = (s: Status) => s === 'Submitted' || s === 'UnderReview';
/** History actions that are decisions by the Office of Research. */
export const DECISION_ACTIONS = ['Approved', 'Verified', 'Sent for rework', 'Returned for correction', 'Rejected'];
/**
 * The history action of a publication accepted by its automatic check (2026-12-15): Crossref and OpenAlex confirmed
 * it, so it needed no Office approval. Its status is Approved; it is shown as Verified.
 */
export const VERIFIED_ACTION = 'Verified';
export const isAutoVerified = (r: { status: Status; history?: HistoryItem[] }) =>
  r.status === 'Approved' && !!r.history && [...r.history].reverse().find((x) => x.action === 'Approved' || x.action === VERIFIED_ACTION)?.action === VERIFIED_ACTION;
/** True when the latest submission was a resubmission after changes were requested. */
export const isResubmission = (h: HistoryItem[]) => [...h].reverse().find((x) => x.action === 'Submitted' || x.action === 'Resubmitted')?.action === 'Resubmitted';
/** The status as shown: a submitted entry that was corrected after review shows as Resubmitted. */
export const statusLabel = (r: { status: Status; history: HistoryItem[] }) => (r.status === 'Submitted' && isResubmission(r.history) ? 'Resubmitted' : isAutoVerified(r) ? 'Verified' : STATUS_LABEL[r.status]);

export interface HistoryItem {
  at: string; // ISO timestamp
  by: string; // display name
  action: string; // Created, Submitted, Review started, Returned for correction, Resubmitted, Approved, Rejected, ...
  remark?: string; // a comment by the Office of Research, or the faculty member's reply when resubmitting
}

/** A platform account as the client sees it (no password hash, ever). */
export interface User {
  id: string;
  /** Signed in with a password someone else chose (temporary): the website asks for a new one before anything else. */
  mustChangePassword?: boolean;
  email: string;
  name: string;
  role: Role;
  status: AccountStatus;
  institutionId: string | null;
  facultyId?: string; // set for faculty accounts: the employee code inside the institution's database
  designation?: string;
}

export interface Institution {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  emailDomain: string;
  status: 'active' | 'suspended';
  createdAt: string;
}

/** Why a faculty member is no longer with the institution. */
export const EXIT_REASONS = ['Retired', 'Resigned', 'Transferred', 'Other'];

export interface Faculty {
  id: string; // employee code, e.g. EMP1001
  title: string; // Dr, Prof, Mr, Ms
  name: string;
  designation: string;
  department: string;
  email: string;
  phone: string;
  joiningDate: string; // yyyy-mm-dd
  orcid: string;
  scopusId: string;
  active: boolean; // false = former faculty: kept for the Office of Research's records, left out of everything current
  exitReason?: string; // EXIT_REASONS, when no longer active
  exitDate?: string; // last working day, yyyy-mm-dd
}

export interface Qualification { degree: string; specialization: string; institution: string; year: string }

/** Degree level for ordering when years are missing or equal: doctorate, then master's, then bachelor's, then anything else. */
function degreeLevel(degree: string): number {
  const d = degree.toLowerCase().replace(/[.\s]/g, '');
  if (/^(phd|dphil|dsc|dlitt|doctor)|doctorate|postdoc/.test(d)) return 3;
  if (/^(m|pg|master)/.test(d)) return 2;
  if (/^(b|ug|bachelor)/.test(d)) return 1;
  return 0;
}

/** Qualifications for display, latest first: by year (newest first), then by degree level; ones with no year go last. */
export function latestFirst<T extends Qualification>(qs: T[]): T[] {
  const year = (q: Qualification) => { const y = parseInt(q.year, 10); return Number.isFinite(y) ? y : -Infinity; };
  return [...qs].sort((a, b) => year(b) - year(a) || degreeLevel(b.degree) - degreeLevel(a.degree));
}
export interface Experience { organisation: string; designation: string; from: string; to: string }
export interface Award { title: string; by: string; year: string }
export interface Membership { body: string; type: string; since: string }
export interface Course { code: string; title: string; level: string }
export interface Supervisee { name: string; degree: string; status: string; year: string; topic: string }
export interface Engagement { type: string; role: string; organisation: string; from: string; to: string }
export interface MediaItem { headline: string; outlet: string; date: string; url: string }
/** "Follow me" links on a researcher's profile. Empty when not given; never invented. */
export interface ProfileLinks { linkedin: string; twitter: string; researchgate: string; github: string; youtube: string; ssrn: string; website: string }
/** Each link, its label, and the sites it may point to ('' = any https address). */
export const PROFILE_LINKS: { key: keyof ProfileLinks; label: string; hint: string; hosts: string[] }[] = [
  { key: 'linkedin', label: 'LinkedIn', hint: 'https://www.linkedin.com/in/…', hosts: ['linkedin.com'] },
  { key: 'twitter', label: 'X (Twitter)', hint: 'https://x.com/…', hosts: ['x.com', 'twitter.com'] },
  { key: 'researchgate', label: 'ResearchGate', hint: 'https://www.researchgate.net/profile/…', hosts: ['researchgate.net'] },
  { key: 'github', label: 'GitHub', hint: 'https://github.com/…', hosts: ['github.com'] },
  { key: 'youtube', label: 'YouTube', hint: 'https://www.youtube.com/@…', hosts: ['youtube.com', 'youtu.be'] },
  { key: 'ssrn', label: 'SSRN', hint: 'https://papers.ssrn.com/…', hosts: ['ssrn.com'] },
  { key: 'website', label: 'Personal website', hint: 'https://…', hosts: [] },
];
/** True when the address is https and on one of the link's sites (or any site for the personal website). */
export function linkAllowed(key: keyof ProfileLinks, url: string) {
  const def = PROFILE_LINKS.find((l) => l.key === key);
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  return !def?.hosts.length || def.hosts.some((h) => host === h || host.endsWith(`.${h}`));
}
export const ENGAGEMENT_TYPES = ['Editorial board', 'Professional society', 'Industry / advisory', 'Policy contribution', 'Other'];
/** Sensible bounds on what is typed (2026-12-08), mirrored in the API (Records.java). */
export const FIELD_LIMITS = { earliestYear: 1950, maxText: 5000, maxDurationMonths: 120, maxFdpDays: 366, maxConferenceDays: 31, maxHoursPerDay: 10, maxAmount: 10_000_000_000, maxImpactFactor: 1000, maxCount: 100_000 } as const;
export const EARLIEST_DATE = `${FIELD_LIMITS.earliestYear}-01-01`;
/** A real calendar date written YYYY-MM-DD. */
export function isRealDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
/** Whole days from one date to another, counting both (1 for a one-day event). */
export function daysInclusive(from: string, to: string) { return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1; }
/** The date and money fields of each kind, with the labels used in messages. */
export const DATE_FIELDS: Partial<Record<string, Record<string, string>>> = {
  grants: { appliedDate: 'Applied date' }, seedMoney: { appliedDate: 'Applied date' }, fdps: { fromDate: 'From date', toDate: 'To date' }, conferences: { fromDate: 'From date', toDate: 'To date' },
  awards: { awardDate: 'Date received' }, ipr: { filingDate: 'Filing date', grantDate: 'Grant / registration date' }, students: { fromDate: 'Start date', toDate: 'End date' }, industry: { fromDate: 'Start date', toDate: 'End date' },
};
export const AMOUNT_FIELDS: Partial<Record<string, Record<string, string>>> = {
  grants: { appliedAmount: 'Applied amount' }, conferences: { registrationFee: 'Registration fee', amountClaimed: 'Amount claimed', sponsorAmount: 'Sponsorship amount' },
  awards: { prizeAmount: 'Prize amount' }, industry: { amount: 'Project value' },
};
/** The bounds every kind shares, per field: text length, real dates from 1950, and money from 0 to ₹1,000 crore. */
export function boundsErrors(kind: string, r: object): Record<string, string> {
  const errs: Record<string, string> = {};
  const rec = r as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) if (typeof v === 'string' && v.length > FIELD_LIMITS.maxText) errs[k] = `Keep this under ${FIELD_LIMITS.maxText.toLocaleString('en-IN')} characters.`;
  for (const [k, label] of Object.entries(DATE_FIELDS[kind] ?? {})) {
    const v = String(rec[k] ?? '');
    if (v && (!isRealDate(v) || v < EARLIEST_DATE)) errs[k] = `${label} must be a real date, from ${FIELD_LIMITS.earliestYear} onwards.`;
  }
  for (const [k, label] of Object.entries(AMOUNT_FIELDS[kind] ?? {})) {
    const v = Number(rec[k] ?? 0);
    if (v < 0) errs[k] = `${label} cannot be negative.`;
    else if (v > FIELD_LIMITS.maxAmount) errs[k] = `${label} is too large: the most is ₹1,000 crore.`;
  }
  return errs;
}
/** The first message of boundsErrors as the server gives it, or ''. */
export function boundsProblem(kind: string, r: object): string {
  const rec = r as Record<string, unknown>;
  if (Object.values(rec).some((v) => typeof v === 'string' && v.length > FIELD_LIMITS.maxText)) return `Keep each field under ${FIELD_LIMITS.maxText.toLocaleString('en-IN')} characters.`;
  return Object.values(boundsErrors(kind, r))[0] ?? '';
}
/** Years typed in the profile tables: four digits from 1950 to this year; "to" may also be "Present". '' when all are fine. */
export function yearsProblem(rows: object[], table: string, keys: string[], thisYear: number): string {
  for (const [i, row] of rows.entries()) {
    const x = row as Record<string, unknown>;
    for (const k of keys) {
      const v = String(x[k] ?? '').trim();
      if (!v || (k === 'to' && v.toLowerCase() === 'present')) continue;
      if (!/^\d{4}$/.test(v) || +v < FIELD_LIMITS.earliestYear || +v > thisYear) return `${table}, row ${i + 1}: enter a year from ${FIELD_LIMITS.earliestYear} to ${thisYear}${k === 'to' ? ', or Present.' : '.'}`;
    }
    const from = String(x.from ?? '').trim(), to = String(x.to ?? '').trim();
    if (/^\d{4}$/.test(from) && /^\d{4}$/.test(to) && to < from) return `${table}, row ${i + 1}: the end year cannot be before the start year.`;
  }
  return '';
}
/** ORCID and Scopus Author ID formats, or '' when both are fine (blank is allowed). */
export function idProblem(orcid: string, scopus: string): string {
  if (orcid && !/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(orcid)) return 'ORCID must look like 0000-0002-1825-0097.';
  if (scopus && !/^\d{6,15}$/.test(scopus)) return 'The Scopus Author ID is a number (digits only), for example 57193456789.';
  return '';
}
/** A faculty member's date of birth must give an age from 25 to 80, inclusive. */
export const DOB_MIN_AGE = 25;
export const DOB_MAX_AGE = 80;
/** Completed years between a YYYY-MM-DD birth date and today; null when the date isn't a real date. */
export function ageOn(dob: string, today: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return +today.slice(0, 4) - +m[1] - (today.slice(5, 10) < dob.slice(5, 10) ? 1 : 0);
}
/** The message both the website and the server give, or '' when the date of birth is acceptable (blank is allowed). */
export function dobProblem(dob: string, today: string): string {
  if (!dob) return '';
  const age = ageOn(dob, today);
  if (age === null) return 'Enter a valid date of birth.';
  return age < DOB_MIN_AGE || age > DOB_MAX_AGE ? `Date of birth must give an age between ${DOB_MIN_AGE} and ${DOB_MAX_AGE} years.` : '';
}
export const SUPERVISION_DEGREES = ['PhD', 'MPhil', 'Masters'];
export const SUPERVISION_STATUS = ['Current', 'Completed'];
export const COURSE_LEVELS = ['Undergraduate', 'Postgraduate', 'Doctoral'];
export const EMPTY_LINKS: ProfileLinks = { linkedin: '', twitter: '', researchgate: '', github: '', youtube: '', ssrn: '', website: '' };
/** Highlights point at the owner's own approved records as "kind:id", at most this many. */
export const MAX_HIGHLIGHTS = 6;

export interface Biodata {
  facultyId: string;
  dob: string;
  gender: string;
  address: string;
  summary: string;
  researchInterests: string;
  googleScholar: string;
  phdGuided: number;
  phdOngoing: number;
  qualifications: Qualification[];
  experience: Experience[];
  awards: Award[];
  memberships: Membership[];
  /** Researcher-profile fields (directory and public profile). */
  expertise: string; // areas of expertise, separated by semicolons
  keywords: string; // research keywords, separated by commas
  sdgs: number[]; // UN Sustainable Development Goals (1-17) the faculty member's work contributes to, as declared in the profile
  photo: string; // small JPEG data URL, '' if none
  scholar: ScholarMetrics;
  /** Expert-finder fields. */
  primaryInterest: string;
  highlights: string[]; // "kind:id" of the owner's approved records, shown first on the profile
  teaching: Course[];
  supervision: Supervisee[];
  availableToSupervise: boolean;
  availableForMedia: boolean;
  engagement: Engagement[];
  media: MediaItem[];
  office: string;
  links: ProfileLinks;
  updatedAt: string;
}

/**
 * Google Scholar metrics as copied from the faculty member's own Scholar profile. Never estimated: a null value
 * shows as "Not available". Each change is stamped with who made it and when.
 */
export interface ScholarMetrics {
  citations: number | null;
  hIndex: number | null;
  i10Index: number | null;
  updatedAt: string; // '' until first entered
  updatedBy: string;
}
export const EMPTY_SCHOLAR: ScholarMetrics = { citations: null, hIndex: null, i10Index: null, updatedAt: '', updatedBy: '' };

/** The 17 UN Sustainable Development Goals, with their official colours. */
export const SDGS: { n: number; title: string; color: string }[] = [
  { n: 1, title: 'No Poverty', color: '#E5243B' },
  { n: 2, title: 'Zero Hunger', color: '#DDA63A' },
  { n: 3, title: 'Good Health and Well-being', color: '#4C9F38' },
  { n: 4, title: 'Quality Education', color: '#C5192D' },
  { n: 5, title: 'Gender Equality', color: '#FF3A21' },
  { n: 6, title: 'Clean Water and Sanitation', color: '#26BDE2' },
  { n: 7, title: 'Affordable and Clean Energy', color: '#FCC30B' },
  { n: 8, title: 'Decent Work and Economic Growth', color: '#A21942' },
  { n: 9, title: 'Industry, Innovation and Infrastructure', color: '#FD6925' },
  { n: 10, title: 'Reduced Inequalities', color: '#DD1367' },
  { n: 11, title: 'Sustainable Cities and Communities', color: '#FD9D24' },
  { n: 12, title: 'Responsible Consumption and Production', color: '#BF8B2E' },
  { n: 13, title: 'Climate Action', color: '#3F7E44' },
  { n: 14, title: 'Life Below Water', color: '#0A97D9' },
  { n: 15, title: 'Life on Land', color: '#56C02B' },
  { n: 16, title: 'Peace, Justice and Strong Institutions', color: '#00689D' },
  { n: 17, title: 'Partnerships for the Goals', color: '#19486A' },
];

/** Fields every workflow record has. */
/** A file stored in the private uploads bucket (A1b): which form field it belongs to, where it is, its name and size. */
export interface FileRef { field: string; key: string; name: string; size: number }

/** A field the institution adds to a record type (G29). Values live in the record's custom map, by id. */
export interface CustomField { id: string; label: string; type: 'text' | 'number' | 'date' | 'yesno' | 'choice'; required: boolean; options?: string[] }
export type CustomValue = string | number | boolean;

export interface Base {
  id: string;
  facultyId: string; // owner (the faculty member who entered it)
  status: Status;
  createdAt: string;
  updatedAt: string;
  history: HistoryItem[];
  /** Uploaded files (PDF, certificates, documents). Empty where uploads are off: then only the file names are kept. */
  attachments?: FileRef[];
  /** Values of the institution's own fields (G29), by field id. */
  custom?: Record<string, CustomValue>;
}

export type AuthorKind = 'Faculty' | 'Student' | 'External' | 'Ex-Faculty' | 'Ex-Student';
export const AUTHOR_KINDS: AuthorKind[] = ['Faculty', 'Student', 'External', 'Ex-Faculty', 'Ex-Student'];

export interface Author {
  kind: AuthorKind;
  code: string; // employee code / roll number, blank for external
  name: string;
  institution: string;
  department: string;
  email: string;
  country?: string; // for external co-authors: country of their institution (collaboration map)
}

export const PUB_TYPES = ['Journal Article', 'Book', 'Book Chapter', 'Conference Paper', 'Technical Report'] as const;
export type PubType = (typeof PUB_TYPES)[number];
export const PUB_CATEGORIES = ['Research Article', 'Review Article', 'Short Communication', 'Case Study', 'Editorial'];
export const INDEXING = ['Scopus', 'Web of Science', 'Scopus + WoS', 'UGC CARE', 'Not Indexed'];
export const QUARTILES = ['Q1', 'Q2', 'Q3', 'Q4', 'NA'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Publication extends Base {
  entryType: PubType;
  category: string;
  title: string;
  doi: string;
  month: string;
  year: number;
  issn: string;
  venue: string; // journal / book / proceedings / publisher
  indexing: string;
  quartile: string;
  impactFactor: number;
  erfRelated: boolean;
  projectReference: string;
  openAccess: boolean;
  authors: Author[];
  pdfName: string;
  /** How often OpenAlex counts the paper as cited, by its DOI (set by the API daily; never saved from a form). */
  citedBy?: number;
  citedAt?: string;
  /** From the same OpenAlex request (2026-12-17): field-weighted citation impact, 1.0 = world average for its field, year and type. */
  fwci?: number;
  /** Where its citations rank among papers of its field and year, 0 to 1. */
  citePercentile?: number;
  /** 1 or 10 when the paper is in the top 1% or 10% of its field and year. */
  citedTop?: 1 | 10;
  /** Citations in each of the last ten years, by year. */
  citesByYear?: Record<string, number>;
  /** Open-access status found by OpenAlex, and where the free full text is. */
  oaStatus?: OaStatus;
  oaUrl?: string;
  /** The paper's main research topic in OpenAlex's classification, with its subfield, field and domain (2026-12-17). */
  topic?: PaperTopic;
  /** UN Sustainable Development Goals OpenAlex maps the paper to (1–17). */
  paperSdgs?: number[];
}

export interface PaperTopic { name: string; subfield?: string; field?: string; domain?: string }

export type OaStatus = 'diamond' | 'gold' | 'green' | 'hybrid' | 'bronze' | 'closed';

export const GRANT_UNITS = ['Indian Grant', 'International Grant', 'Consultancy'];
export const GRANT_TYPES = ['Research Project', 'Consultancy', 'Infrastructure', 'Fellowship', 'Industry Sponsored'];
export const GRANT_SOURCES = ['Central Government', 'State Government', 'Industry', 'International Agency', 'Private Foundation'];
/** Grant status, set by the Office of Research after approval: Applied → Ongoing (sanctioned, running) → Completed; or Not Sanctioned. */
export const GRANT_OUTCOMES = ['Applied', 'Ongoing', 'Completed', 'Not Sanctioned'] as const;
export type GrantOutcome = (typeof GRANT_OUTCOMES)[number];

export interface Investigator {
  kind: AuthorKind;
  code: string;
  name: string;
  role: 'PI' | 'Co-PI' | 'Co-I';
  institution: string;
  department: string;
  sharePct: number;
  country?: string; // for external investigators
}

export interface Grant extends Base {
  unit: string;
  grantType: string;
  utn: string;
  title: string;
  description: string;
  callTitle: string;
  callSource: string;
  source: string;
  agency: string;
  agencyComment: string;
  appliedDate: string;
  appliedAmount: number;
  durationMonths: number;
  erfRelated: boolean;
  matchingGrant: boolean;
  contactNumber: string;
  outcome: GrantOutcome;
  sanctionDate: string;
  sanctionedAmount: number;
  receivedAmount: number;
  investigators: Investigator[];
  enclosures: string[];
  otherRemarks: string;
}

export interface SeedMoney extends Base {
  appliedDate: string;
  category: string; // Faculty / Student
  title: string;
  abstract: string;
  requestedAmount: number;
  sanctionedAmount: number;
  investigators: Investigator[];
}

export const FDP_ROLES = ['Attended', 'Organised', 'Resource Person'];
export const FDP_TYPES = ['FDP', 'Workshop', 'STTP', 'Refresher Course', 'Orientation Programme', 'Online Course (MOOC)'];
export const MODES = ['Offline', 'Online', 'Hybrid'];
export const LEVELS = ['Institutional', 'State', 'National', 'International'];

export interface Fdp extends Base {
  role: string;
  programmeType: string;
  title: string;
  organiser: string;
  sponsoredBy: string;
  mode: string;
  level: string;
  fromDate: string;
  toDate: string;
  hours: number;
  outcome: string; // what was learned / applied
  certificateName: string;
}

export const CONF_PARTICIPATION = ['Paper Presented', 'Poster Presented', 'Invited Talk / Keynote', 'Session Chair', 'Attended', 'Organised'];
export const FUNDING = ['Institution', 'Self', 'External Agency'];

export interface Conference extends Base {
  participation: string;
  conferenceName: string;
  paperTitle: string;
  organiser: string;
  venue: string;
  country: string;
  level: string;
  mode: string;
  fromDate: string;
  toDate: string;
  proceedingsIndexed: string; // Scopus / WoS / Not indexed / NA
  funding: string;
  registrationFee: number;
  amountClaimed: number;
  award: string;
  certificateName: string;
  /** A conference the faculty member conducted (participation 'Organised', 2026-12-07); empty or 0 otherwise. */
  organisingRole: string; // CONDUCT_ROLES
  sponsoredBy: string; // sponsoring or funding body
  sponsorAmount: number; // ₹ received from sponsors, 0 if none
  participants: number;
  papersPresented: number;
  reportName: string; // brochure or event report
  /** The presented paper's DOI, when it was published (2026-12-15): fills the form in and is checked like a publication's. */
  doi?: string;
}
/** The participation value for a conference the faculty member conducted. */
export const CONDUCTED = 'Organised';
export const CONDUCT_ROLES = ['Convener', 'Co-convener', 'Organising Secretary', 'Coordinator', 'Organising Committee Member'];

export const AWARD_CATEGORIES = ['Award', 'Honour / Distinction', 'Fellowship of a Learned Society', 'Best Paper / Presentation', 'Academic or Editorial Recognition', 'Scholarship / Travel Grant'];

/** An honour or award received by a faculty member. */
export interface Honour extends Base {
  category: string;
  title: string; // name of the honour or award
  awardedBy: string; // conferring body
  level: string; // LEVELS
  awardDate: string; // yyyy-mm-dd
  citation: string; // what it recognises
  prizeAmount: number; // ₹, 0 if none
  certificateName: string;
  photos: string[]; // photographs of the occasion (file names, at most AWARD_PHOTOS_MAX), shown beside the certificate
}
export const AWARD_PHOTOS_MAX = 5;
export const isPhotoName = (n: string) => /\.(jpe?g|png|webp)$/i.test(n.trim());

/** Intellectual property, as on the institution's IP submission form. */
export const IP_TYPES = ['Patent', 'Design', 'Copyright', 'Trademark', 'Other'];
export const IP_STATUSES = ['Filed', 'Published', 'Granted / Registered'];
export const IP_OWNERS = ['University', 'Individual(s)', 'Joint', 'Other'];
export const ipIsGranted = (stage: string) => stage === 'Granted / Registered';
export const IP_DESCRIPTION_WORDS = 50;
export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** A patent, design, copyright, trademark or other IP held by a faculty member. */
export interface IntellectualProperty extends Base {
  ipType: string; // IP_TYPES
  ipTypeOther: string; // when ipType is 'Other'
  title: string;
  description: string; // brief, at most IP_DESCRIPTION_WORDS words
  stage: string; // IP_STATUSES
  applicationNumber: string; // application / registration number
  filingDate: string; // yyyy-mm-dd
  grantDate: string; // grant / registration date, yyyy-mm-dd, '' if not yet
  office: string; // office / country, e.g. Indian Patent Office, USPTO, PCT
  owner: string; // IP_OWNERS
  ownerOther: string; // when owner is 'Other'
  funding: string; // funding source / sponsor, if any
  licensed: boolean; // licensed or commercialised
  licensee: string; // partner name, if licensed
  coOwners: string; // co-inventors / co-creators (name, affiliation)
  documentName: string; // filing receipt or registration certificate
  agreementName: string; // funding or ownership agreement, if applicable
  declared: boolean; // information accurate and all co-inventors listed
}
/** The type as shown: the text entered for 'Other'. */
export const ipTypeLabel = (x: { ipType: string; ipTypeOther?: string }) => (x.ipType === 'Other' ? x.ipTypeOther?.trim() || 'Other' : x.ipType);

/** Work that runs over time: student collaborations and industry projects. */
export const WORK_STATUS = ['Ongoing', 'Completed'];

/** Student collaborations (2026-12-07): a faculty member's research with PhD and Masters students. */
export const STUDENT_DEGREES = ['PhD', 'Masters', 'MPhil'];
export const STUDENT_ROLES = ['Supervisor', 'Co-supervisor', 'Project Guide', 'Co-author / Collaborator', 'Mentor'];
export const STUDENT_COLLAB_TYPES = ['Thesis / Dissertation', 'Research Project', 'Joint Publication', 'Patent / IP', 'Conference Presentation', 'Competition / Hackathon', 'Other'];
export interface StudentCollaboration extends Base {
  studentName: string;
  enrolmentNumber: string; // registration / roll number, if known
  degree: string; // STUDENT_DEGREES
  programme: string; // e.g. M.Tech Computer Science, PhD Physics
  collaborationType: string; // STUDENT_COLLAB_TYPES
  role: string; // the faculty member's role, STUDENT_ROLES
  title: string; // project or thesis title
  fromDate: string;
  toDate: string; // '' while ongoing
  workStatus: string; // WORK_STATUS: Ongoing or Completed (not the approval status)
  outcome: string; // results: papers, patents, prizes, placements
  linkedRecords: string; // UniRise ids of related records, e.g. PUB1234
  documentName: string; // proof, e.g. supervision allotment or project approval letter (optional)
}

/** Industry projects (2026-12-07): work a faculty member has done with companies. */
export const INDUSTRY_PROJECT_TYPES = ['Consultancy', 'Sponsored Research', 'Joint Research', 'Product / Technology Development', 'Testing & Services', 'Training / Internship Programme', 'Other'];
export const INDUSTRY_ROLES = ['Principal Investigator', 'Co-Investigator', 'Consultant', 'Team Member'];
export const INDUSTRY_SECTORS = ['Information Technology', 'Manufacturing', 'Automotive', 'Pharmaceuticals', 'Healthcare', 'Energy', 'Electronics', 'Construction', 'Agriculture', 'Finance', 'Telecommunications', 'Biotechnology'];
export interface IndustryProject extends Base {
  company: string;
  sector: string;
  projectType: string; // INDUSTRY_PROJECT_TYPES
  title: string;
  description: string;
  role: string; // INDUSTRY_ROLES
  amount: number; // ₹ value of the project, 0 if none
  fromDate: string;
  toDate: string; // '' while ongoing
  workStatus: string; // WORK_STATUS: Ongoing or Completed (not the approval status)
  contactPerson: string; // company contact: name and designation
  outcome: string; // deliverables and results
  agreementName: string; // MoU, work order or agreement
}

export type EntityKind = 'publications' | 'grants' | 'seedMoney' | 'fdps' | 'conferences' | 'awards' | 'ipr' | 'students' | 'industry';
export const ENTITY_LABEL: Record<EntityKind, string> = {
  publications: 'Publication',
  grants: 'Grant',
  seedMoney: 'Seed Money',
  fdps: 'FDP',
  conferences: 'Conference',
  awards: 'Honour / Award',
  ipr: 'Intellectual Property',
  students: 'Student Collaboration',
  industry: 'Industry Project',
};

export interface Weights {
  q1: number; q2: number; q3: number; q4: number; otherJournal: number;
  book: number; chapter: number; confPaper: number; techReport: number;
  grantSanctioned: number; grantPerLakh: number; seedMoney: number;
  fdpAttended: number; fdpOrganised: number; fdpResource: number;
  confPresented: number; confInvited: number; confChair: number; confAttended: number; confOrganised: number;
  awardInternational: number; awardNational: number; awardOther: number;
  patentGranted: number; patentFiled: number; design: number; copyright: number; trademark: number; ipOther: number;
}

/** Score weights for honours and awards; also fills them in for institutions created before the feature existed. */
export const AWARD_WEIGHT_DEFAULTS = { awardInternational: 6, awardNational: 4, awardOther: 2 };
/** Score weights for intellectual property; also fills them in for institutions created before the feature existed. */
export const IP_WEIGHT_DEFAULTS = { patentGranted: 10, patentFiled: 4, design: 3, copyright: 3, trademark: 2, ipOther: 2 };

export interface Targets {
  publicationsPerFaculty: number; // per academic year
  fdpHoursPerFaculty: number;
  conferencesPerFaculty: number;
  grantAppliedPerFaculty: number; // count of proposals
}

/** A school (or faculty) of a university, holding some of the institution's departments. */
export interface School { name: string; departments: string[] }

export interface Settings {
  institutionName: string;
  institutionTagline: string;
  departments: string[];
  /** Universities organised in schools: every department belongs to exactly one. Empty or missing for an institute or college. */
  schools?: School[];
  /** Record types the institution uses (G28); a type set to false is hidden and the API refuses new entries. Missing means on. */
  features?: Partial<Record<EntityKind, boolean>>;
  /** The institution's own fields per record type (G29). */
  customFields?: Partial<Record<EntityKind, CustomField[]>>;
  /** The institution's own wording of some option lists (G30); a missing or empty list uses the default. */
  lists?: Partial<Record<ListKey, string[]>>;
  academicYearStartMonth: number; // 1-12; 6 = June
  seedMoneyWindowOpen: boolean;
  targets: Targets;
  weights: Weights;
  /** Submission rules the Office of Research sets (2026-12-01). Missing means the defaults below. */
  limits?: Partial<Limits>;
  /** Which reports the institution uses (2026-12-01): reports switched off, and the accreditation reports switched on. */
  reports?: ReportSettings;
}


export interface ReportSettings {
  /** Ids of reports switched off (lib/reports.ts). */
  hidden?: string[];
  /** NAAC Criterion III (Research) report. */
  naac?: boolean;
  /** NIRF research data report. */
  nirf?: boolean;
}
/** A report the institution has not switched off. */
export const reportOn = (s: Settings, id: string) => !(s.reports?.hidden ?? []).includes(id);

export interface Limits {
  /** The most a seed money proposal may request, in rupees. */
  seedMoneyMax: number;
  /** A publication (other than a book) needs its full text uploaded before it can be submitted. */
  pdfRequired: boolean;
}
export const DEFAULT_LIMITS: Limits = { seedMoneyMax: 500000, pdfRequired: true };
/** Largest seed money limit the Office can set: ₹10 crore. */
export const SEED_MONEY_MAX_LIMIT = 100000000;
/** The institution's submission rules, with the defaults filled in. */
export const limitsOf = (s: Settings): Limits => ({
  seedMoneyMax: s.limits?.seedMoneyMax && s.limits.seedMoneyMax > 0 ? s.limits.seedMoneyMax : DEFAULT_LIMITS.seedMoneyMax,
  pdfRequired: s.limits?.pdfRequired !== false,
});

export interface Notice {
  id: string;
  at: string;
  title: string;
  body: string;
}

/** Faculty-editable profile fields. Changes to them wait for the Office of Research before replacing the live profile. */
export const PROFILE_FIELDS = ['dob', 'gender', 'address', 'summary', 'researchInterests', 'googleScholar', 'phdGuided', 'phdOngoing', 'qualifications', 'experience', 'memberships', 'expertise', 'keywords', 'sdgs', 'photo', 'scholar', 'primaryInterest', 'highlights', 'teaching', 'supervision', 'availableToSupervise', 'availableForMedia', 'engagement', 'media', 'office', 'links'] as const;
export const CONTACT_FIELDS = ['email', 'phone', 'orcid', 'scopusId'] as const;

/** A faculty member's proposed profile update: one open request per person, reviewed like any other entry. */
export interface ProfileChange {
  id: string;
  facultyId: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
  history: HistoryItem[];
  biodata: Biodata; // the full proposed profile
  contact: Pick<Faculty, (typeof CONTACT_FIELDS)[number]>;
  changed: string[]; // labels of what differs from the approved profile, for the reviewer
}

/** One institution's data. Each institution has its own database; nothing in here refers to another institution. */
export interface DB {
  version: number;
  settings: Settings;
  faculty: Faculty[];
  biodata: Biodata[];
  publications: Publication[];
  grants: Grant[];
  seedMoney: SeedMoney[];
  fdps: Fdp[];
  conferences: Conference[];
  awards: Honour[];
  ipr: IntellectualProperty[];
  students: StudentCollaboration[];
  industry: IndustryProject[];
  profileChanges: ProfileChange[];
  notices: Notice[];
  seq: number;
}

export type AnyRecord = Publication | Grant | SeedMoney | Fdp | Conference | Honour | IntellectualProperty | StudentCollaboration | IndustryProject;

/** Is this record type used at the institution (G28)? */
export const kindOn = (s: Settings, kind: EntityKind) => s.features?.[kind] !== false;

/** The institution's own fields for a record type (G29). */
export const customFieldsOf = (s: Settings, kind: EntityKind): CustomField[] => s.customFields?.[kind] ?? [];
/** A custom value as text, for record details and exports. */
export const customText = (f: CustomField, v: CustomValue | undefined): string =>
  v === undefined || v === '' ? '' : f.type === 'yesno' ? (v ? 'Yes' : 'No') : String(v);

/**
 * Option lists an institution may reword (G30). Only plain labels: lists that scoring, reports or the API rely on
 * (publication types, quartiles, levels, conference roles, IP types, funding) stay fixed.
 */
export const OPTION_LISTS = {
  designations: { label: 'Faculty designations', defaults: ['Professor', 'Associate Professor', 'Assistant Professor', 'Professor of Practice', 'Adjunct Faculty'] },
  publicationCategories: { label: 'Publication categories', defaults: PUB_CATEGORIES },
  grantTypes: { label: 'Grant types', defaults: GRANT_TYPES },
  grantSources: { label: 'Grant sources', defaults: GRANT_SOURCES },
  fdpTypes: { label: 'FDP programme types', defaults: FDP_TYPES },
} as const;
export type ListKey = keyof typeof OPTION_LISTS;
/** The institution's list, or the default. */
export const listOf = (s: Settings, key: ListKey): string[] => (s.lists?.[key]?.length ? [...s.lists[key]!] : [...OPTION_LISTS[key].defaults]);
/** Keeps a value already chosen selectable after the list was reworded. */
export const withCurrent = (list: string[], v: string | undefined) => (v && !list.includes(v) ? [...list, v] : list);

/** The date field each kind is counted on (dateOf in analytics.ts) and how messages name it (2026-12-31). */
const COUNTED_ON: Partial<Record<string, [string, string]>> = {
  grants: ['appliedDate', 'applied date'], seedMoney: ['appliedDate', 'applied date'], fdps: ['fromDate', 'start date'], conferences: ['fromDate', 'start date'],
  awards: ['awardDate', 'date received'], ipr: ['filingDate', 'filing date'], students: ['fromDate', 'start date'], industry: ['fromDate', 'start date'],
};

/**
 * Tenure (2026-12-31): UniRise records only work done while the faculty member is at this institution, so an entry
 * dated before their joining date is refused (the server gives the same message). Publications carry only a month:
 * one from the joining month is accepted. '' when acceptable or when no joining date is on file.
 */
export function tenureProblem(kind: string, r: Record<string, unknown>, joiningDate: string): string {
  if (!joiningDate || joiningDate.length < 10) return '';
  const dmy = `${joiningDate.slice(8, 10)}/${joiningDate.slice(5, 7)}/${joiningDate.slice(0, 4)}`;
  const msg = (label: string) => `The ${label} is before you joined this institution on ${dmy}. UniRise records only work done while you are here.`;
  if (kind === 'publications') {
    const year = Number(r.year);
    if (!year) return '';
    const m = Math.max(1, MONTHS.indexOf(String(r.month)) + 1);
    return `${year}-${String(m).padStart(2, '0')}` < joiningDate.slice(0, 7) ? msg('publication date') : '';
  }
  const f = COUNTED_ON[kind];
  const d = f ? String(r[f[0]] ?? '') : '';
  return f && d && d < joiningDate ? msg(f[1]) : '';
}

/** The form field that carries the date an entry is counted on, for showing the tenure message next to it. */
export const tenureField = (kind: string) => (kind === 'publications' ? 'year' : COUNTED_ON[kind]?.[0] ?? '');

/**
 * Research supervision counts only scholars guided at this institution (2026-12-31): a scholar who completed before
 * the joining year is refused when the profile is saved (the server gives the same message).
 */
export function supervisionProblem(rows: Supervisee[], joiningDate: string): string {
  const joined = joiningDate.slice(0, 4);
  const x = joined ? rows.find((r) => r.name.trim() && r.status === 'Completed' && r.year && r.year < joined) : undefined;
  return x ? `Research supervision: ${x.name.trim()} completed in ${x.year}, before you joined this institution in ${joined}. List only scholars guided here.` : '';
}

/** The supervision shown and counted for a profile: scholars guided at this institution, and the Ph.D. counts from them. */
export function supervisionHere(b: Pick<Biodata, 'supervision' | 'phdGuided' | 'phdOngoing'> | undefined, joiningDate: string) {
  const joined = joiningDate.slice(0, 4);
  const list = (b?.supervision ?? []).filter((x) => x.status !== 'Completed' || !joined || !x.year || x.year >= joined);
  const phd = list.filter((x) => x.degree === 'PhD');
  return phd.length
    ? { list, guided: phd.filter((x) => x.status === 'Completed').length, ongoing: phd.filter((x) => x.status === 'Current').length }
    : { list, guided: b?.phdGuided ?? 0, ongoing: b?.phdOngoing ?? 0 };
}
