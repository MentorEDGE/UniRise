/**
 * Business and access rules for ONE institution's data. Pure functions: they take the institution's DB and the
 * signed-in actor, check permissions, and mutate the DB (or throw). The server is the only caller; it loads the
 * actor's own institution database, so nothing here can reach another institution.
 */
import type {
  AnyRecord, Author, Biodata, Course, Engagement, HistoryItem, MediaItem, ProfileLinks, Supervisee, DB, EntityKind, Faculty, Grant, Investigator, FileRef, Notice, ProfileChange, Publication, School, Settings, Status, Limits, ReportSettings } from './types';
import { EXIT_REASONS, PROFILE_LINKS, tenureProblem, supervisionProblem, dobProblem, FIELD_LIMITS, EARLIEST_DATE, boundsProblem, daysInclusive, idProblem, isRealDate, yearsProblem, linkAllowed, AUTHOR_KINDS, AWARD_CATEGORIES, AWARD_PHOTOS_MAX, CONDUCTED, CONDUCT_ROLES, INDUSTRY_PROJECT_TYPES, INDUSTRY_ROLES, STUDENT_COLLAB_TYPES, STUDENT_DEGREES, STUDENT_ROLES, WORK_STATUS, isPhotoName, GRANT_OUTCOMES, EMPTY_LINKS, EMPTY_SCHOLAR, ENGAGEMENT_TYPES, MAX_HIGHLIGHTS, SUPERVISION_DEGREES, SUPERVISION_STATUS, IP_DESCRIPTION_WORDS, IP_OWNERS, IP_STATUSES, IP_TYPES, LEVELS, PUB_TYPES, wordCount, DEFAULT_LIMITS, SEED_MONEY_MAX_LIMIT, limitsOf } from './types';
import type { Conference, IndustryProject, IntellectualProperty, StudentCollaboration } from './types';
import { normalizeDoi } from './doi';

/** 'office' is the Office of Research acting on one institution's database (record approvals only). */
export interface Actor { userId: string; name: string; role: 'management' | 'faculty' | 'office'; facultyId?: string }

/** Error with an HTTP status; the server turns it into the response. */
export class RuleError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const forbid = (m: string) => new RuleError(403, m);
const notFound = (what = 'Entry') => new RuleError(404, `${what} not found.`);
const invalid = (m: string) => new RuleError(400, m);

const now = () => new Date().toISOString();

// ---------- credit and visibility ----------

/** Faculty who get credit for a record: the owner plus internal faculty co-authors / co-investigators. */
export function creditedFaculty(kind: EntityKind, r: AnyRecord): string[] {
  const ids = new Set([r.facultyId]);
  if (kind === 'publications') (r as Publication).authors.forEach((a) => a.kind === 'Faculty' && a.code && ids.add(a.code));
  if (kind === 'grants' || kind === 'seedMoney') (r as Grant).investigators.forEach((a) => a.kind === 'Faculty' && a.code && ids.add(a.code));
  return [...ids];
}

export const isEditable = (r: { status: Status }) => r.status === 'Draft' || r.status === 'Rework';

/**
 * Faculty see only records they are credited on (any state): nothing of other faculty's profiles or records.
 * Management sees APPROVED records of its own institution only: drafts, submissions waiting for review, rework and
 * rejections belong to the Office of Research approval workflow and are not shown to management.
 */
export function canView(actor: Actor, kind: EntityKind, r: AnyRecord) {
  if (actor.role === 'office') return true;
  if (actor.role === 'management') return r.status === 'Approved';
  return creditedFaculty(kind, r).includes(actor.facultyId!);
}

const KINDS: EntityKind[] = ['publications', 'grants', 'seedMoney', 'fdps', 'conferences', 'awards', 'ipr', 'students', 'industry'];

/** What management sees of a record's history: creation, the final approval and funding outcomes, never any remark. */
export function managementHistory(h: HistoryItem[]): HistoryItem[] {
  const approved = [...h].reverse().find((x) => x.action === 'Approved' || x.action === 'Verified'); // by the Office, or verified automatically
  return h.filter((x) => x.action === 'Created' || x === approved || x.action.startsWith('Outcome')).filter((x, i, a) => x.action !== 'Created' || a.findIndex((y) => y.action === 'Created') === i).map(({ remark: _r, ...x }) => x);
}

/** The slice of the institution's data this actor may receive. */
export function scopeFor(db: DB, actor: Actor): DB {
  // The Office of Research: everything except faculty drafts, which stay private to their author until submitted
  // (as the entry form promises; same rule as the Java API's DataSlice, QA finding 2026-11-20).
  if (actor.role === 'office') {
    const out: DB = { ...db, profileChanges: (db.profileChanges ?? []).filter((c) => c.status !== 'Draft') };
    for (const k of KINDS) (out[k] as AnyRecord[]) = (db[k] as AnyRecord[]).filter((r) => r.status !== 'Draft');
    return out;
  }
  if (actor.role === 'management') {
    const out: DB = { ...db };
    // Approved records only, and without the review conversation: comments, returns and resubmissions stay between
    // the faculty member and the Office of Research. Management sees when the record was created and approved.
    // Former faculty (retired, resigned, transferred) stay with the Office of Research for the record; management sees
    // current faculty only, and records that credit at least one of them.
    const current = new Set(db.faculty.filter((f) => f.active).map((f) => f.id));
    for (const k of KINDS) (out[k] as AnyRecord[]) = (db[k] as AnyRecord[]).filter((r) => r.status === 'Approved' && creditedFaculty(k, r).some((id) => current.has(id))).map((r) => ({ ...r, history: managementHistory(r.history) }));
    out.biodata = db.biodata.filter((b) => current.has(b.facultyId));
    out.profileChanges = []; // pending profile edits are not institutional information until approved
    out.faculty = db.faculty.filter((f) => f.active);
    return out;
  }
  const me = actor.facultyId!;
  const out: DB = {
    ...db,
    // Colleagues: only name, title, department and employee code, so co-authors can be picked in entry forms.
    faculty: db.faculty.filter((f) => f.id === me || f.active).map((f) => (f.id === me ? f : { id: f.id, title: f.title, name: f.name, department: f.department, designation: '', email: '', phone: '', joiningDate: '', orcid: '', scopusId: '', active: true })),
    biodata: db.biodata.filter((b) => b.facultyId === me),
    profileChanges: (db.profileChanges ?? []).filter((c) => c.facultyId === me),
    publications: [], grants: [], seedMoney: [], fdps: [], conferences: [], awards: [], ipr: [], students: [], industry: [],
  };
  for (const k of KINDS) (out[k] as AnyRecord[]) = (db[k] as AnyRecord[]).filter((r) => canView(actor, k, r));
  return out;
}

// ---------- input sanitising ----------

type Spec = Record<string, 'string' | 'number' | 'boolean' | 'strings' | 'authors' | 'investigators'>;
const SPECS: Record<EntityKind, Spec> = {
  publications: { entryType: 'string', category: 'string', title: 'string', doi: 'string', month: 'string', year: 'number', issn: 'string', venue: 'string', indexing: 'string', quartile: 'string', impactFactor: 'number', erfRelated: 'boolean', projectReference: 'string', openAccess: 'boolean', authors: 'authors', pdfName: 'string' },
  grants: { unit: 'string', grantType: 'string', utn: 'string', title: 'string', description: 'string', callTitle: 'string', callSource: 'string', source: 'string', agency: 'string', agencyComment: 'string', appliedDate: 'string', appliedAmount: 'number', durationMonths: 'number', erfRelated: 'boolean', matchingGrant: 'boolean', contactNumber: 'string', investigators: 'investigators', enclosures: 'strings', otherRemarks: 'string' },
  seedMoney: { appliedDate: 'string', category: 'string', title: 'string', abstract: 'string', requestedAmount: 'number', investigators: 'investigators' },
  fdps: { role: 'string', programmeType: 'string', title: 'string', organiser: 'string', sponsoredBy: 'string', mode: 'string', level: 'string', fromDate: 'string', toDate: 'string', hours: 'number', outcome: 'string', certificateName: 'string' },
  conferences: { participation: 'string', conferenceName: 'string', paperTitle: 'string', doi: 'string', organiser: 'string', venue: 'string', country: 'string', level: 'string', mode: 'string', fromDate: 'string', toDate: 'string', proceedingsIndexed: 'string', funding: 'string', registrationFee: 'number', amountClaimed: 'number', award: 'string', certificateName: 'string', organisingRole: 'string', sponsoredBy: 'string', sponsorAmount: 'number', participants: 'number', papersPresented: 'number', reportName: 'string' },
  awards: { category: 'string', title: 'string', awardedBy: 'string', level: 'string', awardDate: 'string', citation: 'string', prizeAmount: 'number', certificateName: 'string', photos: 'strings' },
  students: { studentName: 'string', enrolmentNumber: 'string', degree: 'string', programme: 'string', collaborationType: 'string', role: 'string', title: 'string', fromDate: 'string', toDate: 'string', workStatus: 'string', outcome: 'string', linkedRecords: 'string', documentName: 'string' },
  industry: { company: 'string', sector: 'string', projectType: 'string', title: 'string', description: 'string', role: 'string', amount: 'number', fromDate: 'string', toDate: 'string', workStatus: 'string', contactPerson: 'string', outcome: 'string', agreementName: 'string' },
  ipr: { ipType: 'string', ipTypeOther: 'string', title: 'string', description: 'string', stage: 'string', applicationNumber: 'string', filingDate: 'string', grantDate: 'string', office: 'string', owner: 'string', ownerOther: 'string', funding: 'string', licensed: 'boolean', licensee: 'string', coOwners: 'string', documentName: 'string', agreementName: 'string', declared: 'boolean' },
};
const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const kindOf = (v: unknown) => (AUTHOR_KINDS.includes(v as never) ? (v as Author['kind']) : 'External');
const list = <T,>(v: unknown, max: number, fn: (x: Record<string, unknown>) => T): T[] => (Array.isArray(v) ? v.slice(0, max).map((x) => fn((x ?? {}) as Record<string, unknown>)) : []);

/** Keeps only the known fields of a record, with the right types. Workflow fields are never taken from input. */
function sanitize(kind: EntityKind, input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, t] of Object.entries(SPECS[kind])) {
    const v = input[k];
    if (t === 'string') out[k] = str(v);
    else if (t === 'number') out[k] = num(v);
    else if (t === 'boolean') out[k] = v === true;
    else if (t === 'strings') out[k] = list(v as unknown, 50, (x) => x as unknown).map((x) => str(x, 300)).filter(Boolean);
    else if (t === 'authors') out[k] = list(v, 100, (a): Author => ({ kind: kindOf(a.kind), code: str(a.code, 40), name: str(a.name, 200), institution: str(a.institution, 300), department: str(a.department, 300), email: str(a.email, 200), country: str(a.country, 80) }));
    else out[k] = list(v, 30, (a): Investigator => ({ kind: kindOf(a.kind), code: str(a.code, 40), name: str(a.name, 200), role: (['PI', 'Co-PI', 'Co-I'].includes(a.role as string) ? a.role : 'Co-I') as Investigator['role'], institution: str(a.institution, 300), department: str(a.department, 300), sharePct: num(a.sharePct), country: str(a.country, 80) }));
  }
  out.attachments = files(input.attachments); // every record kind may carry uploaded files
  return out;
}

/** Where an uploaded file is stored: <institution>/<uploader>/<uuid>/<file name> (the Java API's UploadController). */
export const FILE_KEY = /^[a-z][a-z0-9_]{2,30}\/[0-9]{1,18}\/[0-9a-f-]{36}\/[^/\\]{1,150}$/;
function files(v: unknown): FileRef[] {
  return list(v, 30, (f) => ({ field: str(f.field, 40), key: str(f.key, 400), name: str(f.name, 150), size: num(f.size) }))
    .filter((f) => FILE_KEY.test(f.key) && /^[a-zA-Z]{1,40}$/.test(f.field));
}

/** Core checks repeated on the server; the forms do the same and more for a friendlier message. */
function validate(db: DB, kind: EntityKind, r: AnyRecord, submit: boolean) {
  const need = (v: unknown, label: string) => { if (typeof v === 'string' ? !v.trim() : !v) throw invalid(`${label} is required.`); };
  const today = new Date().toISOString().slice(0, 10);
  const bound = boundsProblem(kind, r);
  if (bound) throw invalid(bound);
  if (kind === 'publications') {
    const p = r as Publication;
    if (!PUB_TYPES.includes(p.entryType)) throw invalid('Choose an entry type.');
    need(p.title, 'Title'); need(p.venue, 'Venue');
    if (p.year > new Date().getFullYear() || p.year < 1950) throw invalid('Enter a valid publication year.');
    if (!p.authors.some((a) => a.code === r.facultyId)) throw invalid('You must be listed as one of the authors.');
    if (p.authors.some((a) => !a.name.trim())) throw invalid('Every author needs a name.');
    if (p.entryType === 'Journal Article') {
      need(p.doi.trim(), 'DOI / Webpage link');
      if (p.issn.trim() && !/^\d{7}[\dXx]$/.test(p.issn.trim())) throw invalid('ISSN must be 8 characters without hyphen or space.');
    }
    if (p.impactFactor < 0 || p.impactFactor > FIELD_LIMITS.maxImpactFactor) throw invalid(`Impact factor must be between 0 and ${FIELD_LIMITS.maxImpactFactor}.`);
    const doi = p.doi.trim().toLowerCase();
    if (doi) {
      const dup = db.publications.find((x) => x.id !== r.id && x.doi.trim().toLowerCase() === doi);
      if (dup) throw invalid(`This DOI is already entered as ${dup.id}. Ask the owner to add you as an author instead.`);
    }
    if (submit && limitsOf(db.settings).pdfRequired && p.entryType !== 'Book' && !p.pdfName) throw invalid('Upload the full text before submitting (optional for books).');
  }
  if (kind === 'grants' || kind === 'seedMoney') {
    const g = r as Grant;
    need(g.title, 'Title');
    if (kind === 'grants') {
      need(g.unit, 'Grant unit'); need(g.grantType, 'Grant type'); need(g.agency, 'Grant agency'); need(g.appliedDate, 'Grant applied date');
      if (g.appliedAmount <= 0) throw invalid('Enter the applied amount.');
      if (!Number.isInteger(g.durationMonths) || g.durationMonths < 1 || g.durationMonths > FIELD_LIMITS.maxDurationMonths) throw invalid(`Enter the duration in whole months, from 1 to ${FIELD_LIMITS.maxDurationMonths}.`);
      if (g.contactNumber && !/^[0-9+\- ]{7,15}$/.test(g.contactNumber.trim())) throw invalid('Enter a valid phone number.');
      if (submit && !g.enclosures.length) throw invalid('Attach at least the proposal document before submitting.');
    } else need((r as unknown as { abstract: string }).abstract, 'Abstract');
    if ((r as unknown as { appliedDate: string }).appliedDate > today) throw invalid('Applied date cannot be in the future.');
    const seedMax = limitsOf(db.settings).seedMoneyMax;
    if (kind === 'seedMoney' && ((r as unknown as { requestedAmount: number }).requestedAmount <= 0 || (r as unknown as { requestedAmount: number }).requestedAmount > seedMax)) throw invalid(`Requested amount must be between ₹1 and ₹${seedMax.toLocaleString('en-IN')}.`);
    const inv = g.investigators;
    if (!inv.some((i) => i.code === r.facultyId)) throw invalid('You must be one of the investigators.');
    if (inv.some((i) => i.sharePct < 0 || i.sharePct > 100)) throw invalid("Each investigator's share must be between 0% and 100%.");
    if (inv.reduce((a, x) => a + x.sharePct, 0) !== 100) throw invalid('Investigator shares must add up to 100%.');
    if (inv.filter((i) => i.role === 'PI').length !== 1) throw invalid('There must be exactly one PI.');
    if (inv.some((i) => !i.name.trim())) throw invalid('Every investigator needs a name.');
  }
  if (kind === 'fdps' || kind === 'conferences') {
    const x = r as unknown as { fromDate: string; toDate: string; title?: string; conferenceName?: string };
    need(kind === 'fdps' ? x.title : x.conferenceName, kind === 'fdps' ? 'Programme title' : 'Conference name');
    need(x.fromDate, 'From date'); need(x.toDate, 'To date');
    if (x.toDate < x.fromDate) throw invalid('To date must be on or after the from date.');
    if (x.toDate > today) throw invalid('Enter it after it has taken place.');
    const days = daysInclusive(x.fromDate, x.toDate);
    const c = r as unknown as Conference;
    if (kind === 'fdps') {
      const f = r as unknown as { organiser: string; hours: number; certificateName: string };
      need(f.organiser, 'Organising institution');
      if (days > FIELD_LIMITS.maxFdpDays) throw invalid('A programme can last at most a year. Check the dates.');
      if (f.hours <= 0) throw invalid('Enter the duration in hours.');
      if (f.hours > days * FIELD_LIMITS.maxHoursPerDay) throw invalid(`More than ${FIELD_LIMITS.maxHoursPerDay} hours per day. Check the hours and dates.`);
      if (submit && !f.certificateName) throw invalid('Upload the certificate before submitting.');
    } else {
      need(c.venue, 'Venue');
      if (days > FIELD_LIMITS.maxConferenceDays) throw invalid(`A conference can last at most ${FIELD_LIMITS.maxConferenceDays} days. Check the dates.`);
      if ((c.participants ?? 0) > FIELD_LIMITS.maxCount || (c.papersPresented ?? 0) > FIELD_LIMITS.maxCount) throw invalid('The number of participants or papers is too large. Check the numbers.');
      if (c.participation === CONDUCTED) {
        if (submit && !c.reportName) throw invalid('Upload the brochure or event report before submitting.');
      } else {
        if (c.participation.includes('Presented') || c.participation.includes('Invited')) need(c.paperTitle.trim(), 'Paper / talk title');
        const doi = (c.doi ?? '').trim();
        if (doi && !c.participation.includes('Presented')) throw invalid('A DOI is only for a presented paper or poster.');
        if (doi && !normalizeDoi(doi)) throw invalid('Enter the paper’s DOI, such as 10.1109/ICC.2024.1234 (a doi.org link works too).');
        if (c.funding !== 'Institution' && c.amountClaimed > 0) throw invalid('Only institution-funded participation can claim an amount.');
        if (submit && !c.certificateName) throw invalid('Upload the participation certificate before submitting.');
      }
    }
    if (kind === 'conferences' && c.participation === CONDUCTED) {
      if (!CONDUCT_ROLES.includes(c.organisingRole)) throw invalid('Choose your role in conducting the conference.');
      if (c.participants < 1) throw invalid('Enter the number of participants.');
      if (c.sponsorAmount < 0 || c.papersPresented < 0) throw invalid('Numbers cannot be negative.');
    }
  }
  if (kind === 'awards') {
    const a = r as unknown as { category: string; title: string; awardedBy: string; level: string; awardDate: string; prizeAmount: number };
    if (!AWARD_CATEGORIES.includes(a.category)) throw invalid('Choose a category.');
    need(a.title, 'Name of the honour or award'); need(a.awardedBy, 'Conferred by'); need(a.awardDate, 'Date received');
    if (!LEVELS.includes(a.level)) throw invalid('Choose a level.');
    if (a.awardDate > today) throw invalid('Enter an honour after it has been received.');
    if (a.prizeAmount < 0) throw invalid('Prize amount cannot be negative.');
    if (submit && !(r as unknown as { certificateName: string }).certificateName) throw invalid('Upload the certificate or letter before submitting.');
    const photos = (r as unknown as { photos: string[] }).photos;
    if (photos.length > AWARD_PHOTOS_MAX) throw invalid(`Add at most ${AWARD_PHOTOS_MAX} photos.`);
    if (photos.some((n) => !isPhotoName(n))) throw invalid('Photos must be JPEG, PNG or WebP images.');
  }
  if (kind === 'ipr') {
    const x = r as unknown as IntellectualProperty;
    if (!IP_TYPES.includes(x.ipType)) throw invalid('Choose the type of IP.');
    if (x.ipType === 'Other') need(x.ipTypeOther, 'The type of IP (other)');
    need(x.title, 'Title'); need(x.description, 'Brief description');
    if (wordCount(x.description) > IP_DESCRIPTION_WORDS) throw invalid(`Keep the brief description to ${IP_DESCRIPTION_WORDS} words.`);
    if (!IP_STATUSES.includes(x.stage)) throw invalid('Choose the status.');
    need(x.applicationNumber, 'Application / registration number'); need(x.filingDate, 'Filing date'); need(x.office, 'Office / country');
    if (x.filingDate > today) throw invalid('Enter it after it has been filed.');
    if (x.grantDate && x.grantDate < x.filingDate) throw invalid('The grant / registration date cannot be before the filing date.');
    if (x.grantDate > today) throw invalid('The grant / registration date cannot be in the future.');
    if (!IP_OWNERS.includes(x.owner)) throw invalid('Choose the registered owner / applicant.');
    if (x.owner === 'Other') need(x.ownerOther, 'The registered owner / applicant (other)');
    if (x.licensed) need(x.licensee, 'Partner name');
    const dup = db.ipr.find((y) => y.id !== r.id && y.applicationNumber.trim().toLowerCase() === x.applicationNumber.trim().toLowerCase());
    if (dup) throw invalid(`This application / registration number is already entered as ${dup.id}.`);
    if (submit && !x.documentName) throw invalid('Attach the filing receipt or registration certificate before submitting.');
    if (submit && !x.declared) throw invalid('Confirm the declaration before submitting.');
  }
  if (kind === 'students' || kind === 'industry') {
    const w = r as unknown as { fromDate: string; toDate: string; workStatus: string; role: string; title: string };
    if (kind === 'students') {
      const s = r as unknown as StudentCollaboration;
      need(s.studentName, 'Student name');
      if (!STUDENT_DEGREES.includes(s.degree)) throw invalid("Choose the student's degree.");
      if (!STUDENT_COLLAB_TYPES.includes(s.collaborationType)) throw invalid('Choose the kind of collaboration.');
      if (!STUDENT_ROLES.includes(s.role)) throw invalid('Choose your role.');
      need(s.title, 'Project / thesis title');
    } else {
      const p = r as unknown as IndustryProject;
      need(p.company, 'Company / organisation');
      if (!INDUSTRY_PROJECT_TYPES.includes(p.projectType)) throw invalid('Choose the type of project.');
      need(p.title, 'Project title');
      if (!INDUSTRY_ROLES.includes(p.role)) throw invalid('Choose your role.');
      if (p.amount < 0) throw invalid('Project value cannot be negative.');
    }
    if (!WORK_STATUS.includes(w.workStatus)) throw invalid('Choose the status: Ongoing or Completed.');
    need(w.fromDate, 'Start date');
    if (w.fromDate > today) throw invalid('The start date cannot be in the future.');
    if (w.workStatus === 'Completed' && !w.toDate) throw invalid('Enter the end date of completed work.');
    if (w.toDate && w.toDate < w.fromDate) throw invalid('The end date cannot be before the start date.');
    if (w.workStatus === 'Completed' && w.toDate > today) throw invalid('Completed work cannot end in the future.');
    if (kind === 'industry' && submit && !(r as unknown as IndustryProject).agreementName) throw invalid('Attach the MoU, work order or agreement before submitting.');
  }
}

// ---------- workflow records ----------

const PREFIX: Record<EntityKind, string> = { publications: 'PUB', grants: 'GRT', seedMoney: 'SM', fdps: 'FDP', conferences: 'CNF', awards: 'AWD', ipr: 'IPR', students: 'STU', industry: 'IND' };

function requireFaculty(actor: Actor, db: DB) {
  if (actor.role !== 'faculty' || !actor.facultyId) throw forbid('Entries are made by faculty members.');
  if (!db.faculty.find((f) => f.id === actor.facultyId)?.active) throw forbid('Your faculty profile is inactive.');
}
function requireOffice(actor: Actor) {
  if (actor.role !== 'office') throw forbid('Only the Office of Research can approve entries.');
}

/** Faculty create or edit their own entry; `submit` sends it for approval. Returns the saved id. */
export function saveRecord(db: DB, actor: Actor, kind: EntityKind, input: Record<string, unknown>, submit: boolean): string {
  if (!SPECS[kind]) throw notFound('Entry type');
  requireFaculty(actor, db);
  const list = db[kind] as AnyRecord[];
  const id = typeof input.id === 'string' && input.id ? input.id : '';
  const existing = id ? list.find((r) => r.id === id) : undefined;
  if (id && (!existing || !canView(actor, kind, existing))) throw notFound();
  if (existing && existing.facultyId !== actor.facultyId) throw forbid('You can only edit entries you created.');
  if (existing && !isEditable(existing)) throw forbid(existing.status === 'Submitted' || existing.status === 'UnderReview' ? 'This entry is with the Office of Research and is locked until it is reviewed.' : `This entry is ${existing.status.toLowerCase()} and can no longer be edited.`);
  if (kind === 'seedMoney' && !existing && !db.settings.seedMoneyWindowOpen) throw forbid('The seed money window is closed for this quarter.');

  const at = now();
  const history = [...(existing?.history ?? [])];
  history.push({ at, by: actor.name, action: existing ? 'Edited' : 'Created' });
  const note = str(input.note, 1000).trim(); // the faculty member's reply to the Office of Research, sent with the (re)submission
  if (submit) history.push({ at, by: actor.name, action: existing?.status === 'Rework' ? 'Resubmitted' : 'Submitted', ...(note ? { remark: note } : {}) });
  let newId = id;
  if (!newId) { db.seq += 1; newId = `${PREFIX[kind]}${db.seq}`; }
  // Funding outcome fields belong to management; keep what is stored.
  const keep = kind === 'grants'
    ? { outcome: (existing as Grant | undefined)?.outcome ?? 'Applied', sanctionDate: (existing as Grant | undefined)?.sanctionDate ?? '', sanctionedAmount: (existing as Grant | undefined)?.sanctionedAmount ?? 0, receivedAmount: (existing as Grant | undefined)?.receivedAmount ?? 0 }
    : kind === 'seedMoney' ? { sanctionedAmount: (existing as unknown as { sanctionedAmount?: number })?.sanctionedAmount ?? 0 } : {};
  const saved = {
    ...sanitize(kind, input), ...keep, id: newId, facultyId: actor.facultyId!, status: submit ? 'Submitted' : existing?.status ?? 'Draft',
    createdAt: existing?.createdAt ?? at, updatedAt: at, history,
  } as unknown as AnyRecord;
  validate(db, kind, saved, submit);
  const tenure = tenureProblem(kind, saved as unknown as Record<string, unknown>, db.faculty.find((f) => f.id === actor.facultyId)?.joiningDate ?? '');
  if (tenure) throw invalid(tenure);
  const i = list.findIndex((r) => r.id === newId);
  if (i >= 0) list[i] = saved; else list.unshift(saved);
  return newId;
}

export function deleteRecord(db: DB, actor: Actor, kind: EntityKind, id: string) {
  requireFaculty(actor, db);
  const list = db[kind] as AnyRecord[];
  const i = list.findIndex((x) => x.id === id);
  if (i < 0 || !canView(actor, kind, list[i])) throw notFound();
  if (list[i].facultyId !== actor.facultyId) throw forbid('You can only delete your own entries.');
  if (list[i].status !== 'Draft') throw forbid('Only drafts can be deleted.');
  list.splice(i, 1);
}

export type Decision = 'Approved' | 'Rework' | 'Rejected';

/** The Office of Research opens a submitted entry for review: Submitted → Under Review. Already under review: no change. */
export function startReview(db: DB, actor: Actor, kind: EntityKind, id: string) {
  requireOffice(actor);
  const list = db[kind] as AnyRecord[];
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw notFound();
  if (list[i].status === 'UnderReview') return;
  if (list[i].status !== 'Submitted') throw invalid('Only submitted entries can be reviewed.');
  const at = now();
  list[i] = { ...list[i], status: 'UnderReview', updatedAt: at, history: [...list[i].history, { at, by: actor.name, action: 'Review started' }] } as AnyRecord;
}

/** Approve, request changes to, or reject an entry that is submitted or under review. Office of Research only. */
export function review(db: DB, actor: Actor, kind: EntityKind, id: string, decision: Decision, remark: string, sanctionedAmount?: number) {
  requireOffice(actor);
  if (!['Approved', 'Rework', 'Rejected'].includes(decision)) throw invalid('Unknown decision.');
  const list = db[kind] as AnyRecord[];
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw notFound();
  if (list[i].status !== 'Submitted' && list[i].status !== 'UnderReview') throw invalid('Only submitted entries can be reviewed.');
  const note = str(remark, 1000).trim();
  if (decision !== 'Approved' && !note) throw invalid('Give a remark so the faculty member knows what to change.');
  const at = now();
  const action = decision === 'Approved' ? 'Approved' : decision === 'Rework' ? 'Returned for correction' : 'Rejected';
  // A decision taken straight from the queue still passes through review, so every record's history reads the same way.
  const started = list[i].status === 'Submitted' ? [{ at, by: actor.name, action: 'Review started' }] : [];
  const updated = { ...list[i], status: decision, updatedAt: at, history: [...list[i].history, ...started, { at, by: actor.name, action, ...(note ? { remark: note } : {}) }] } as AnyRecord;
  if (kind === 'seedMoney' && decision === 'Approved' && sanctionedAmount != null) {
    if (num(sanctionedAmount) < 0) throw invalid('Sanctioned amount cannot be negative.');
    (updated as unknown as { sanctionedAmount: number }).sanctionedAmount = num(sanctionedAmount);
  }
  list[i] = updated;
}

/** Records the funding outcome of an approved grant. Office of Research only: management has read-only access. */
export function updateGrantOutcome(db: DB, actor: Actor, id: string, patch: Pick<Grant, 'outcome' | 'sanctionDate' | 'sanctionedAmount' | 'receivedAmount'>) {
  requireOffice(actor);
  const i = db.grants.findIndex((g) => g.id === id);
  if (i < 0) throw notFound('Grant');
  if (db.grants[i].status !== 'Approved') throw invalid('Record the outcome after the grant entry is approved.');
  if (!(GRANT_OUTCOMES as readonly string[]).includes(patch.outcome)) throw invalid('Unknown outcome.');
  const clean = { outcome: patch.outcome, sanctionDate: str(patch.sanctionDate, 10), sanctionedAmount: num(patch.sanctionedAmount), receivedAmount: num(patch.receivedAmount) };
  if (clean.receivedAmount > clean.sanctionedAmount) throw invalid('Received amount cannot exceed the sanctioned amount.');
  if ((clean.outcome === 'Ongoing' || clean.outcome === 'Completed') && (!clean.sanctionDate || clean.sanctionedAmount <= 0)) throw invalid('Enter the sanction date and the sanctioned amount.');
  if (clean.sanctionDate > now().slice(0, 10)) throw invalid('The sanction date cannot be in the future.');
  if (clean.sanctionedAmount < 0 || clean.receivedAmount < 0) throw invalid('Amounts cannot be negative.');
  if (clean.sanctionedAmount > FIELD_LIMITS.maxAmount) throw invalid('The sanctioned amount is too large: the most is ₹1,000 crore.');
  if (clean.sanctionDate && (!isRealDate(clean.sanctionDate) || clean.sanctionDate < EARLIEST_DATE)) throw invalid(`The sanction date must be a real date, from ${FIELD_LIMITS.earliestYear} onwards.`);
  if (clean.sanctionDate && db.grants[i].appliedDate && clean.sanctionDate < db.grants[i].appliedDate) throw invalid('The sanction date cannot be before the date the grant was applied for.');
  const at = now();
  db.grants[i] = { ...db.grants[i], ...clean, updatedAt: at, history: [...db.grants[i].history, { at, by: actor.name, action: `Outcome set to ${clean.outcome}` }] };
}

// ---------- people ----------

const metric = (v: unknown) => (v === null || v === undefined || v === '' ? null : typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : NaN);
const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

/** Checks and cleans a proposed profile. Google Scholar metrics keep their old stamp unless the numbers changed. */
function cleanBiodata(b: Biodata, prev: Biodata | undefined, by: string): Biodata {
  const inS = (b.scholar ?? {}) as Partial<Biodata['scholar']>;
  const m = { citations: metric(inS.citations), hIndex: metric(inS.hIndex), i10Index: metric(inS.i10Index) };
  if (Object.values(m).some((v) => Number.isNaN(v))) throw invalid('Google Scholar metrics must be whole numbers of 0 or more, or left blank.');
  // Two facts that always hold on Google Scholar; they catch values typed into the wrong box.
  if (m.hIndex != null && m.citations != null && m.hIndex * m.hIndex > m.citations) throw invalid('The h-index cannot be that high for this citation count. Copy the values exactly from the Google Scholar profile.');
  if (m.hIndex != null && m.i10Index != null && m.hIndex >= 10 && m.i10Index < m.hIndex) throw invalid('With an h-index of 10 or more, the i10-index is at least the h-index. Check the values on the Google Scholar profile.');
  const old = prev?.scholar ?? EMPTY_SCHOLAR;
  const changed = m.citations !== old.citations || m.hIndex !== old.hIndex || m.i10Index !== old.i10Index;
  const scholar = changed ? { ...m, updatedAt: now(), updatedBy: by } : old;
  const photo = str(b.photo, Infinity);
  // Refused rather than cut short: a shortened image would be saved broken. Photos are resized well below this.
  if (photo.length > 400_000) throw invalid('The photograph is too large (at most about 290 KB). Choose a smaller image.');
  if (photo && !PHOTO.test(photo)) throw invalid('The photograph must be a JPEG, PNG or WebP image.');
  const sdgs = [...new Set(Array.isArray(b.sdgs) ? b.sdgs.filter((n) => Number.isInteger(n) && n >= 1 && n <= 17) : [])].sort((x, y) => x - y);
  const scholarUrl = str(b.googleScholar, 300).trim();
  if (scholarUrl && !/^https:\/\/scholar\.google\.[a-z.]+\//.test(scholarUrl)) throw invalid('The Google Scholar link must start with https://scholar.google.');
  const dobError = dobProblem(str(b.dob, 10), now().slice(0, 10));
  if (dobError) throw invalid(dobError);
  const rows = <T,>(v: unknown, keys: (keyof T)[]) => list(v, 50, (x) => Object.fromEntries(keys.map((k) => [k, str(x[k as string], 300)])) as T);
  const supervision = rows<Supervisee>(b.supervision, ['name', 'degree', 'status', 'year', 'topic']).filter((x) => x.name.trim()).map((x) => ({ ...x, degree: SUPERVISION_DEGREES.includes(x.degree) ? x.degree : 'PhD', status: SUPERVISION_STATUS.includes(x.status) ? x.status : 'Current' }));
  const phd = phdCounts(supervision);
  const year = new Date().getFullYear();
  const yearError = yearsProblem(rows(b.qualifications, ['year'] as never[]), 'Educational qualifications', ['year'], year)
    || yearsProblem(rows(b.experience, ['from', 'to'] as never[]), 'Experience', ['from', 'to'], year)
    || yearsProblem(rows(b.memberships, ['since'] as never[]), 'Professional memberships', ['since'], year)
    || yearsProblem(supervision, 'Research supervision', ['year'], year)
    || yearsProblem(rows(b.engagement, ['from', 'to'] as never[]), 'Engagement', ['from', 'to'], year);
  if (yearError) throw invalid(yearError);
  if (rows<{ headline: string; date: string }>(b.media, ['headline', 'date']).some((m) => m.headline.trim() && m.date && (!isRealDate(m.date) || m.date > now().slice(0, 10)))) throw invalid('Media coverage: enter a real date, not in the future.');
  return {
    facultyId: b.facultyId, dob: str(b.dob, 10), gender: str(b.gender, 40), address: str(b.address, 500), summary: str(b.summary, 3000),
    researchInterests: str(b.researchInterests, 1000), googleScholar: scholarUrl, phdGuided: phd ? phd.guided : num(b.phdGuided), phdOngoing: phd ? phd.ongoing : num(b.phdOngoing),
    qualifications: rows(b.qualifications, ['degree', 'specialization', 'institution', 'year']),
    experience: rows(b.experience, ['organisation', 'designation', 'from', 'to']),
    awards: prev?.awards ?? [],
    memberships: rows(b.memberships, ['body', 'type', 'since']),
    expertise: str(b.expertise, 1000), keywords: str(b.keywords, 500), sdgs, photo, scholar,
    primaryInterest: str(b.primaryInterest, 120).trim(),
    highlights: [...new Set(list(b.highlights, MAX_HIGHLIGHTS, (x) => x as unknown).map((x) => str(x, 40)).filter((x) => /^(publications|grants|seedMoney|conferences|awards|ipr):[A-Z]+\d+$/.test(x)))],
    teaching: rows<Course>(b.teaching, ['code', 'title', 'level']).filter((c) => c.title.trim()),
    supervision,
    availableToSupervise: b.availableToSupervise === true, availableForMedia: b.availableForMedia === true,
    engagement: rows<Engagement>(b.engagement, ['type', 'role', 'organisation', 'from', 'to']).filter((x) => x.organisation.trim() || x.role.trim()).map((x) => ({ ...x, type: ENGAGEMENT_TYPES.includes(x.type) ? x.type : 'Other' })),
    media: rows<MediaItem>(b.media, ['headline', 'outlet', 'date', 'url']).filter((x) => x.headline.trim()).map((x) => { if (x.url && !/^https?:\/\//.test(x.url)) throw invalid('Media links must start with http:// or https://.'); return x; }),
    office: str(b.office, 200),
    links: (() => {
      const l = (b.links ?? {}) as Partial<ProfileLinks>;
      const out = Object.fromEntries(PROFILE_LINKS.map(({ key }) => [key, str(l[key], 300).trim()])) as unknown as ProfileLinks;
      for (const { key, label, hosts } of PROFILE_LINKS) {
        const v = out[key];
        if (v && !linkAllowed(key, v)) throw invalid(hosts.length ? `The ${label} link must be an https:// address on ${hosts.join(' or ')}.` : `The ${label} link must start with https://.`);
      }
      return out;
    })(),
    updatedAt: prev?.updatedAt ?? now(),
  };
}

/**
 * Ph.D. guided and ongoing, counted from the scholars listed under supervision. Null when no Ph.D. scholar is listed:
 * the faculty member may then give the numbers without naming anyone.
 */
export function phdCounts(supervision: Supervisee[]): { guided: number; ongoing: number } | null {
  const phd = supervision.filter((x) => x.degree === 'PhD');
  return phd.length ? { guided: phd.filter((x) => x.status === 'Completed').length, ongoing: phd.filter((x) => x.status === 'Current').length } : null;
}

const FIELD_LABEL: Record<string, string> = {
  dob: 'Date of birth', gender: 'Gender', address: 'Address', summary: 'Biography', researchInterests: 'Research interests', googleScholar: 'Google Scholar link',
  phdGuided: 'Ph.D. guided', phdOngoing: 'Ph.D. ongoing', qualifications: 'Qualifications', experience: 'Experience', memberships: 'Memberships',
  expertise: 'Areas of expertise', keywords: 'Keywords', sdgs: 'SDGs', photo: 'Photograph', scholar: 'Google Scholar metrics',
  primaryInterest: 'Primary interest', highlights: 'Highlights', teaching: 'Teaching', supervision: 'Supervision', availableToSupervise: 'Available to supervise',
  availableForMedia: 'Available for media comment', engagement: 'Engagement', media: 'Media coverage', office: 'Office location', links: 'Profile links',
  email: 'Email', phone: 'Phone', orcid: 'ORCID', scopusId: 'Scopus ID',
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A faculty member proposes changes to their own profile. Nothing on the live profile changes: the proposal waits
 * for the Office of Research. One open proposal per person; editing it again updates that proposal.
 */
export function proposeProfileChange(db: DB, actor: Actor, input: { biodata: Biodata; contact: Partial<Faculty> }, submit: boolean): string {
  if (actor.role !== 'faculty' || !actor.facultyId) throw forbid('Profiles are updated by the faculty member, and approved by the Office of Research.');
  const me = actor.facultyId;
  const f = db.faculty.find((x) => x.id === me);
  if (!f?.active) throw forbid('Your faculty profile is inactive.');
  db.profileChanges ??= [];
  const prev = db.biodata.find((x) => x.facultyId === me);
  const open = db.profileChanges.find((c) => c.facultyId === me && ['Draft', 'Submitted', 'UnderReview', 'Rework'].includes(c.status));
  if (open?.status === 'UnderReview') throw forbid('Your profile update is being reviewed by the Office of Research. You can change it again after the review.');
  const biodata = cleanBiodata({ ...(input.biodata ?? {}), facultyId: me } as Biodata, prev, actor.name);
  const supError = supervisionProblem(biodata.supervision, db.faculty.find((f) => f.id === me)?.joiningDate ?? '');
  if (supError) throw invalid(supError);
  const c = input.contact ?? {};
  const contact = { email: str(c.email, 200).trim(), phone: str(c.phone, 20), orcid: str(c.orcid, 19).trim(), scopusId: str(c.scopusId, 20).trim() };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact.email)) throw invalid('Enter a valid email address.');
  const idError = idProblem(contact.orcid, contact.scopusId);
  if (idError) throw invalid(idError);
  const base = prev ? normalizeBiodata(prev) : blankBiodata(me);
  const changed = [
    ...PROFILE_KEYS.filter((k) => !same(biodata[k], base[k])),
    ...(['email', 'phone', 'orcid', 'scopusId'] as const).filter((k) => contact[k] !== f[k]),
  ].map((k) => FIELD_LABEL[k]);
  if (!changed.length) throw invalid('Nothing has changed compared with your approved profile.');
  const at = now();
  const history = [...(open?.history ?? [])];
  history.push({ at, by: actor.name, action: open ? 'Edited' : 'Created' });
  if (submit) history.push({ at, by: actor.name, action: open?.status === 'Rework' ? 'Resubmitted' : 'Submitted' });
  let id = open?.id;
  if (!id) { db.seq += 1; id = `PRF${db.seq}`; }
  const next: ProfileChange = { id, facultyId: me, status: submit ? 'Submitted' : open?.status === 'Submitted' ? 'Submitted' : open?.status ?? 'Draft', createdAt: open?.createdAt ?? at, updatedAt: at, history, biodata, contact, changed };
  db.profileChanges = [next, ...db.profileChanges.filter((x) => x.id !== id)];
  return id;
}
const PROFILE_KEYS = ['dob', 'gender', 'address', 'summary', 'researchInterests', 'googleScholar', 'phdGuided', 'phdOngoing', 'qualifications', 'experience', 'memberships', 'expertise', 'keywords', 'sdgs', 'photo', 'scholar', 'primaryInterest', 'highlights', 'teaching', 'supervision', 'availableToSupervise', 'availableForMedia', 'engagement', 'media', 'office', 'links'] as const;

/** The Office of Research opens a submitted profile update for review. */
export function startProfileReview(db: DB, actor: Actor, id: string) {
  requireOffice(actor);
  const i = (db.profileChanges ?? []).findIndex((c) => c.id === id);
  if (i < 0) throw notFound('Profile update');
  const c = db.profileChanges[i];
  if (c.status === 'UnderReview') return;
  if (c.status !== 'Submitted') throw invalid('Only submitted profile updates can be reviewed.');
  const at = now();
  db.profileChanges[i] = { ...c, status: 'UnderReview', updatedAt: at, history: [...c.history, { at, by: actor.name, action: 'Review started' }] };
}

/** Office of Research decision on a proposed profile update. Only an approval touches the live profile. */
export function reviewProfileChange(db: DB, actor: Actor, id: string, decision: Decision, remark: string) {
  requireOffice(actor);
  if (!['Approved', 'Rework', 'Rejected'].includes(decision)) throw invalid('Unknown decision.');
  const i = (db.profileChanges ?? []).findIndex((c) => c.id === id);
  if (i < 0) throw notFound('Profile update');
  const c = db.profileChanges[i];
  if (c.status !== 'Submitted' && c.status !== 'UnderReview') throw invalid('Only submitted profile updates can be reviewed.');
  const note = str(remark, 1000).trim();
  if (decision !== 'Approved' && !note) throw invalid('Give a remark so the faculty member knows what to change.');
  const at = now();
  const action = decision === 'Approved' ? 'Approved' : decision === 'Rework' ? 'Returned for correction' : 'Rejected';
  const started = c.status === 'Submitted' ? [{ at, by: actor.name, action: 'Review started' }] : [];
  db.profileChanges[i] = { ...c, status: decision, updatedAt: at, history: [...c.history, ...started, { at, by: actor.name, action, ...(note ? { remark: note } : {}) }] };
  if (decision !== 'Approved') return;
  const bi = db.biodata.findIndex((x) => x.facultyId === c.facultyId);
  const approved = { ...c.biodata, updatedAt: at };
  if (bi >= 0) db.biodata[bi] = approved; else db.biodata.push(approved);
  db.faculty = db.faculty.map((f) => (f.id === c.facultyId ? { ...f, ...c.contact } : f));
}

export const blankBiodata = (facultyId: string, at = now()): Biodata => ({
  facultyId, dob: '', gender: '', address: '', summary: '', researchInterests: '', googleScholar: '', phdGuided: 0, phdOngoing: 0, qualifications: [], experience: [], awards: [], memberships: [],
  expertise: '', keywords: '', sdgs: [], photo: '', scholar: { ...EMPTY_SCHOLAR },
  primaryInterest: '', highlights: [], teaching: [], supervision: [], availableToSupervise: false, availableForMedia: false, engagement: [], media: [], office: '', links: { ...EMPTY_LINKS },
  updatedAt: at,
});

/** Fills in profile fields added after a biodata row was stored. */
export const normalizeBiodata = (b: Biodata): Biodata => ({ ...blankBiodata(b.facultyId, b.updatedAt), ...b, scholar: { ...EMPTY_SCHOLAR, ...(b.scholar ?? {}) }, sdgs: Array.isArray(b.sdgs) ? b.sdgs : [], links: { ...EMPTY_LINKS, ...(b.links ?? {}) } });

/**
 * Official faculty details (name, designation, department, status). Office of Research only: faculty propose their
 * contact details through a profile update, and Top-Level Management has read-only access.
 */
export function saveFaculty(db: DB, actor: Actor, input: Faculty, isNew = false) {
  const f: Faculty = {
    id: str(input.id, 20).trim(), title: str(input.title, 10), name: str(input.name, 200).trim(), designation: str(input.designation, 100), department: str(input.department, 200),
    email: str(input.email, 200).trim(), phone: str(input.phone, 20), joiningDate: str(input.joiningDate, 10), orcid: str(input.orcid, 19), scopusId: str(input.scopusId, 20), active: input.active !== false,
  };
  requireOffice(actor);
  // Former faculty: why and when they left. Restoring someone as active clears both.
  if (f.active) { f.exitReason = ''; f.exitDate = ''; } else {
    f.exitReason = str(input.exitReason, 40); f.exitDate = str(input.exitDate, 10);
    if (!EXIT_REASONS.includes(f.exitReason)) throw invalid('Choose why the faculty member left: Retired, Resigned, Transferred or Other.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.exitDate)) throw invalid('Enter the last working day.');
    if (f.joiningDate && f.exitDate < f.joiningDate) throw invalid('The last working day cannot be before the joining date.');
  }
  if (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) throw invalid('Enter a valid email address.');
  if (f.joiningDate && (!isRealDate(f.joiningDate) || f.joiningDate < EARLIEST_DATE)) throw invalid(`The joining date must be a real date, from ${FIELD_LIMITS.earliestYear} onwards.`);
  const fIdError = idProblem(f.orcid.trim(), f.scopusId.trim());
  if (fIdError) throw invalid(fIdError);
  if (!/^[A-Za-z0-9-]{3,20}$/.test(f.id)) throw invalid('Employee code must be 3-20 letters or digits.');
  if (!f.name) throw invalid('Name is required.');
  if (!db.settings.departments.includes(f.department)) throw invalid('Choose one of the institution’s departments.');
  const exists = db.faculty.some((x) => x.id.toLowerCase() === f.id.toLowerCase());
  if (isNew) {
    if (exists) throw invalid(`Employee code ${f.id} already exists.`);
    db.faculty.push(f);
    db.biodata.push(blankBiodata(f.id));
  } else {
    if (!exists) throw notFound('Faculty member');
    db.faculty = db.faculty.map((x) => (x.id === f.id ? f : x));
  }
}

/** Used by the Office of Research approval: links a new faculty account to a profile, creating the profile if needed. */
export function ensureFacultyProfile(db: DB, p: { id: string; title: string; name: string; designation: string; department: string; email: string }) {
  const existing = db.faculty.find((x) => x.id.toLowerCase() === p.id.toLowerCase());
  if (existing) return existing.id;
  if (!/^[A-Za-z0-9-]{3,20}$/.test(p.id)) throw invalid('Employee code must be 3-20 letters or digits.');
  if (!db.settings.departments.includes(p.department)) throw invalid('Choose one of the institution’s departments.');
  db.faculty.push({ id: p.id, title: p.title || 'Dr.', name: p.name, designation: p.designation || 'Assistant Professor', department: p.department, email: p.email, phone: '', joiningDate: now().slice(0, 10), orcid: '', scopusId: '', active: true });
  db.biodata.push(blankBiodata(p.id));
  return p.id;
}

/**
 * Schools of a university (none for an institute or college). Each needs a unique name; every department belongs to
 * exactly one school, and only to departments the institution has. The Java API applies the same rules.
 */
export function cleanSchools(input: unknown, departments: string[]): School[] {
  const schools = list(input, 50, (x) => x as unknown).map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return { name: str(o.name, 200).trim(), departments: list(o.departments, 100, (d) => d as unknown).map((d) => str(d, 200).trim()).filter(Boolean) };
  });
  if (!schools.length) return [];
  const names = new Set<string>(), placed = new Map<string, string>();
  for (const sc of schools) {
    if (!sc.name) throw invalid('Every school needs a name.');
    if (names.has(sc.name.toLowerCase())) throw invalid(`There are two schools called “${sc.name}”.`);
    names.add(sc.name.toLowerCase());
    for (const d of sc.departments) {
      if (!departments.includes(d)) throw invalid(`“${d}” is not one of the institution's departments.`);
      if (placed.has(d)) throw invalid(`“${d}” is in both “${placed.get(d)}” and “${sc.name}”; a department belongs to one school.`);
      placed.set(d, sc.name);
    }
  }
  const unplaced = departments.filter((d) => !placed.has(d));
  if (unplaced.length) throw invalid(`Choose a school for ${unplaced.map((d) => `“${d}”`).join(', ')}.`);
  return schools.map((sc) => ({ name: sc.name, departments: departments.filter((d) => sc.departments.includes(d)) })); // departments in the institution's order
}

/** The Office's submission rules, checked as the server does (InstitutionController.limits). */
export function cleanLimits(l: Settings['limits']): Limits {
  const max = Math.round(num(l?.seedMoneyMax ?? DEFAULT_LIMITS.seedMoneyMax));
  if (!(max >= 1 && max <= SEED_MONEY_MAX_LIMIT)) throw invalid('The seed money limit must be between ₹1 and ₹10,00,00,000.');
  return { seedMoneyMax: max, pdfRequired: l?.pdfRequired !== false };
}

/** Reports switched off and accreditation reports switched on, checked as the server does (InstitutionController.reports). */
export function cleanReports(r: Settings['reports']): ReportSettings {
  const hidden = [...new Set(list(r?.hidden as unknown, 500, (x) => x as unknown).map((x) => str(x, 80)).filter((x) => /^[a-z0-9-]{1,80}$/.test(x)))];
  return { hidden, naac: r?.naac === true, nirf: r?.nirf === true };
}

export function saveSettings(db: DB, actor: Actor, s: Settings) {
  requireOffice(actor); // institution settings and notices are not managed by Top-Level Management
  if (!str(s.institutionName).trim()) throw invalid('Institution name is required.');
  const departments = list(s.departments as unknown, 100, (x) => x as unknown).map((d) => str(d, 200).trim()).filter(Boolean);
  if (!departments.length) throw invalid('Keep at least one department.');
  const used = new Set(db.faculty.map((f) => f.department));
  for (const d of db.settings.departments) if (used.has(d) && !departments.includes(d)) throw invalid(`“${d}” still has faculty; move them first.`);
  const schools = cleanSchools(s.schools, departments);
  const nums = <T extends object>(o: T, ref: T) => Object.fromEntries(Object.keys(ref).map((k) => [k, Math.max(0, num((o as Record<string, unknown>)?.[k]))])) as T;
  db.settings = {
    institutionName: str(s.institutionName, 200).trim(), institutionTagline: str(s.institutionTagline, 200), departments, ...(schools.length ? { schools } : {}),
    academicYearStartMonth: Math.min(12, Math.max(1, Math.round(num(s.academicYearStartMonth)) || 6)), seedMoneyWindowOpen: s.seedMoneyWindowOpen === true,
    targets: nums(s.targets, db.settings.targets), weights: nums(s.weights, db.settings.weights),
    limits: cleanLimits(s.limits),
    reports: cleanReports(s.reports),
  };
}

export function addNotice(db: DB, actor: Actor, title: string, body: string) {
  requireOffice(actor); // institution settings and notices are not managed by Top-Level Management
  if (!str(title).trim()) throw invalid('Title is required.');
  db.seq += 1;
  db.notices.unshift({ id: `N${db.seq}`, at: now(), title: str(title, 200).trim(), body: str(body, 2000).trim() } as Notice);
}
export function deleteNotice(db: DB, actor: Actor, id: string) {
  requireOffice(actor); // institution settings and notices are not managed by Top-Level Management
  db.notices = db.notices.filter((n) => n.id !== id);
}

/** Fills in fields added after an IP record was saved (older records used per-type stages and a separate country). */
export function normalizeIp(x: Partial<IntellectualProperty> & Pick<IntellectualProperty, 'stage' | 'office' | 'status'> & Record<string, unknown>): IntellectualProperty {
  const STAGE: Record<string, string> = { Applied: 'Filed', 'Under Examination': 'Published', Granted: 'Granted / Registered', Registered: 'Granted / Registered' };
  const country = typeof x.country === 'string' ? x.country : '';
  const { country: _c, registrationNumber: _r, ...rest } = x;
  return {
    ipTypeOther: '', description: '', grantDate: '', owner: 'University', ownerOther: '', funding: '', licensed: false, licensee: '', coOwners: '', agreementName: '', declared: x.status !== 'Draft',
    ...rest,
    stage: STAGE[x.stage] ?? x.stage,
    office: x.office && country && !x.office.includes(country) ? `${x.office}, ${country}` : x.office || country,
  } as IntellectualProperty;
}

