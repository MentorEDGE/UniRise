import type { ReactNode } from 'react';
import type { Column } from '../components/ui';
import { StatusBadge } from '../components/ui';
import { dateOf, fmtDate, inr, isSanctioned } from './analytics';
import { GrantProgressBar } from '../components/grantProgress';
import { PhotoStrip } from '../components/photos';
import { fileUrl } from './store';
import { OA_LABEL, fwciText, topicText } from './citations';
import type { AnyRecord, Conference, DB, EntityKind, Fdp, Grant, Honour, IndustryProject, IntellectualProperty, Publication, SeedMoney, StudentCollaboration } from './types';
import { AWARD_CATEGORIES, INDUSTRY_PROJECT_TYPES, IP_TYPES, ipTypeLabel, SDGS, statusLabel, STUDENT_COLLAB_TYPES } from './types';

export interface EntityConfig {
  kind: EntityKind;
  label: string;
  plural: string;
  entryPath: string;
  viewPath: string;
  typeOf: (r: AnyRecord) => string; // the "Entry Type" column / filter
  typeOptions: string[];
  title: (r: AnyRecord) => string;
  columns: Column<AnyRecord>[]; // kind-specific columns shown between title and status
  details: (r: AnyRecord) => [string, ReactNode][];
}

const people = (list: { name: string; kind: string; role?: string; institution: string; sharePct?: number }[]) => (
  <ol style={{ margin: 0, paddingLeft: 16 }}>
    {list.map((a, i) => <li key={i}>{a.name} <span className="muted">({a.kind}{a.role ? `, ${a.role}` : ''}{a.sharePct != null ? `, ${a.sharePct}%` : ''}) – {a.institution || '—'}</span></li>)}
  </ol>
);
const yn = (b: boolean) => (b ? 'Yes' : 'No');
/** A file field: a link that opens the stored file (A1b), or just the name where uploads are off. */
const file = (r: AnyRecord, field: string, n: string): ReactNode => {
  if (!n) return <span className="muted">Not attached</span>;
  const f = r.attachments?.find((a) => a.field === field && a.name === n) ?? r.attachments?.find((a) => a.field === field && field !== 'enclosures');
  return f ? <a href={fileUrl(f.key)} target="_blank" rel="noreferrer">📎 {n}</a> : `📎 ${n}`;
};

export const ENTITIES: Record<EntityKind, EntityConfig> = {
  publications: {
    kind: 'publications', label: 'Publication', plural: 'Publications', entryPath: '/publications/entry', viewPath: '/publications',
    typeOf: (r) => (r as Publication).entryType,
    typeOptions: ['Journal Article', 'Book', 'Book Chapter', 'Conference Paper', 'Technical Report'],
    title: (r) => (r as Publication).title,
    columns: [
      { key: 'category', label: 'Category', value: (r) => (r as Publication).category },
      { key: 'venue', label: 'Journal / Venue', value: (r) => (r as Publication).venue },
      { key: 'quartile', label: 'Quartile', value: (r) => (r as Publication).quartile },
      { key: 'year', label: 'Year', value: (r) => (r as Publication).year, num: true },
      { key: 'citedBy', label: 'Citations', value: (r) => (r as Publication).citedBy ?? '', render: (r) => (r as Publication).citedBy?.toLocaleString('en-IN') ?? <span className="muted">—</span>, num: true },
    ],
    details: (r) => {
      const p = r as Publication;
      return [
        ['Entry Type', p.entryType], ['Category', p.category], ['Title', p.title], ['DOI / Webpage', p.doi ? <a href={p.doi} target="_blank" rel="noreferrer">{p.doi}</a> : '—'],
        ['Journal / Venue', p.venue], ['ISSN / ISBN', p.issn || '—'], ['Published', `${p.month} ${p.year}`], ['Indexing', p.indexing],
        ['Citations', typeof p.citedBy === 'number' ? `${p.citedBy} (OpenAlex, counted ${fmtDate(p.citedAt ?? '')})` : '—'],
        ...(typeof p.fwci === 'number' ? [['Field-weighted impact', fwciText(p.fwci)] as [string, ReactNode]] : []),
        ...(p.citedTop ? [['Citation rank', `Top ${p.citedTop}% of its field and year`] as [string, ReactNode]] : []),
        ...(p.topic ? [['Research topic (OpenAlex)', topicText(p.topic)] as [string, ReactNode]] : []),
        ...(p.paperSdgs?.length ? [['SDGs (OpenAlex)', p.paperSdgs.filter((n) => n >= 1 && n <= 17).map((n) => `SDG ${n} ${SDGS[n - 1].title}`).join('; ')] as [string, ReactNode]] : []),
        ...(p.oaStatus ? [['Open access (OpenAlex)', p.oaUrl && p.oaStatus !== 'closed' ? <>{OA_LABEL[p.oaStatus]} · <a href={p.oaUrl} target="_blank" rel="noreferrer">free full text ↗</a></> : OA_LABEL[p.oaStatus]] as [string, ReactNode]] : []),
        ['Quartile', p.quartile], ['Impact Factor', p.impactFactor || '—'], ['Open Access', yn(p.openAccess)], ['ERF Related', yn(p.erfRelated)],
        ['Project Reference', p.projectReference || 'No'], ['Authors', people(p.authors)], ['Full text', file(p, 'pdfName', p.pdfName)],
      ];
    },
  },
  grants: {
    kind: 'grants', label: 'Grant', plural: 'Grants', entryPath: '/grants/entry', viewPath: '/grants',
    typeOf: (r) => (r as Grant).grantType,
    typeOptions: ['Research Project', 'Consultancy', 'Infrastructure', 'Fellowship', 'Industry Sponsored'],
    title: (r) => (r as Grant).title,
    columns: [
      { key: 'agency', label: 'Agency', value: (r) => (r as Grant).agency },
      { key: 'applied', label: 'Applied', value: (r) => (r as Grant).appliedAmount, render: (r) => inr((r as Grant).appliedAmount), num: true },
      // Ongoing and Completed grants show how far through their term they are, under the status.
      { key: 'outcome', label: 'Grant Status', value: (r) => (r as Grant).outcome, render: (r) => <span className="gp-cell">{(r as Grant).outcome}{isSanctioned(r as Grant) && <GrantProgressBar g={r as Grant} compact />}</span> },
      { key: 'sanctioned', label: 'Sanctioned', value: (r) => (r as Grant).sanctionedAmount, render: (r) => ((r as Grant).sanctionedAmount ? inr((r as Grant).sanctionedAmount) : '—'), num: true },
    ],
    details: (r) => {
      const g = r as Grant;
      return [
        ['Grant Unit', g.unit], ['Grant Type', g.grantType], ['UTN', g.utn || '—'], ['Title', g.title], ['Description', g.description || '—'],
        ['Grant Call', `${g.callTitle || '—'} (${g.callSource || 'source not given'})`], ['Grant Source', g.source], ['Agency', g.agency],
        ['Agency Comment', g.agencyComment || '—'], ['Applied Date', fmtDate(g.appliedDate)], ['Applied Amount', inr(g.appliedAmount)],
        ['Duration', `${g.durationMonths} months`], ['ERF Related', yn(g.erfRelated)], ['Matching grant for capital items', yn(g.matchingGrant)],
        ['Contact Number', g.contactNumber || '—'], ['Grant Status', g.outcome], ...(g.outcome === 'Ongoing' || g.outcome === 'Completed' ? [['Progress', <GrantProgressBar g={g} />] as [string, ReactNode]] : []), ['Sanction Date', fmtDate(g.sanctionDate) || '—'],
        ['Sanctioned Amount', g.sanctionedAmount ? inr(g.sanctionedAmount) : '—'], ['Received Amount', g.receivedAmount ? inr(g.receivedAmount) : '—'],
        ['Investigators', people(g.investigators)], ['Enclosures', g.enclosures.length ? <>{g.enclosures.map((n, i) => <span key={i}>{i ? ', ' : ''}{file(g, 'enclosures', n)}</span>)}</> : '—'], ['Other remarks', g.otherRemarks || '—'],
      ];
    },
  },
  seedMoney: {
    kind: 'seedMoney', label: 'Seed Money', plural: 'Seed Money Proposals', entryPath: '/seed-money/entry', viewPath: '/seed-money',
    typeOf: (r) => (r as SeedMoney).category, typeOptions: ['Faculty', 'Student'],
    title: (r) => (r as SeedMoney).title,
    columns: [
      { key: 'applied', label: 'Applied Date', value: (r) => (r as SeedMoney).appliedDate, render: (r) => fmtDate((r as SeedMoney).appliedDate) },
      { key: 'requested', label: 'Requested', value: (r) => (r as SeedMoney).requestedAmount, render: (r) => inr((r as SeedMoney).requestedAmount), num: true },
      { key: 'sanctioned', label: 'Sanctioned', value: (r) => (r as SeedMoney).sanctionedAmount, render: (r) => ((r as SeedMoney).sanctionedAmount ? inr((r as SeedMoney).sanctionedAmount) : '—'), num: true },
    ],
    details: (r) => {
      const s = r as SeedMoney;
      return [['Category Applied', s.category], ['Applied Date', fmtDate(s.appliedDate)], ['Title of the Project', s.title], ['Abstract', s.abstract || '—'],
        ['Requested Amount', inr(s.requestedAmount)], ['Sanctioned Amount', s.sanctionedAmount ? inr(s.sanctionedAmount) : '—'], ['Investigators', people(s.investigators)]];
    },
  },
  fdps: {
    kind: 'fdps', label: 'FDP', plural: 'FDPs', entryPath: '/fdp/entry', viewPath: '/fdp',
    typeOf: (r) => (r as Fdp).programmeType,
    typeOptions: ['FDP', 'Workshop', 'STTP', 'Refresher Course', 'Orientation Programme', 'Online Course (MOOC)'],
    title: (r) => (r as Fdp).title,
    columns: [
      { key: 'role', label: 'Role', value: (r) => (r as Fdp).role },
      { key: 'organiser', label: 'Organiser', value: (r) => (r as Fdp).organiser },
      { key: 'mode', label: 'Mode', value: (r) => (r as Fdp).mode },
      { key: 'from', label: 'From', value: (r) => (r as Fdp).fromDate, render: (r) => fmtDate((r as Fdp).fromDate) },
      { key: 'hours', label: 'Hours', value: (r) => (r as Fdp).hours, num: true },
    ],
    details: (r) => {
      const f = r as Fdp;
      return [['Role', f.role], ['Programme Type', f.programmeType], ['Title', f.title], ['Organised by', f.organiser], ['Sponsored by', f.sponsoredBy || '—'],
        ['Mode', f.mode], ['Level', f.level], ['Dates', `${fmtDate(f.fromDate)} to ${fmtDate(f.toDate)}`], ['Duration', `${f.hours} hours`],
        ['Outcome / Learning applied', f.outcome || '—'], ['Certificate', file(f, 'certificateName', f.certificateName)]];
    },
  },
  conferences: {
    kind: 'conferences', label: 'Conference', plural: 'Conferences', entryPath: '/conferences/entry', viewPath: '/conferences',
    // A conference the faculty member organised reads "Conducted" (its stored participation value stays 'Organised').
    typeOf: (r) => ((r as Conference).participation === 'Organised' ? 'Conducted' : (r as Conference).participation),
    typeOptions: ['Paper Presented', 'Poster Presented', 'Invited Talk / Keynote', 'Session Chair', 'Attended', 'Conducted'],
    title: (r) => (r as Conference).conferenceName,
    columns: [
      { key: 'level', label: 'Level', value: (r) => (r as Conference).level },
      { key: 'venue', label: 'Venue', value: (r) => (r as Conference).venue },
      { key: 'from', label: 'From', value: (r) => (r as Conference).fromDate, render: (r) => fmtDate((r as Conference).fromDate) },
      { key: 'funding', label: 'Funding', value: (r) => (r as Conference).funding },
    ],
    details: (r) => {
      const c = r as Conference;
      if (c.participation === 'Organised') {
        return [['Participation', 'Conducted the conference'], ['Role', c.organisingRole || '—'], ['Conference', c.conferenceName], ['Organised by', c.organiser || '—'],
          ['Venue', `${c.venue}, ${c.country}`], ['Level', c.level], ['Mode', c.mode], ['Dates', `${fmtDate(c.fromDate)} to ${fmtDate(c.toDate)}`],
          ['Participants', c.participants || '—'], ['Papers presented', c.papersPresented || '—'], ['Proceedings indexed', c.proceedingsIndexed],
          ['Sponsored by', c.sponsoredBy || '—'], ['Sponsorship received', c.sponsorAmount ? inr(c.sponsorAmount) : '—'],
          ['Brochure / event report', file(c, 'reportName', c.reportName ?? '')]];
      }
      return [['Participation', c.participation], ['Conference', c.conferenceName], ['Paper / Talk Title', c.paperTitle || '—'], ['Organiser', c.organiser],
        ['Venue', `${c.venue}, ${c.country}`], ['Level', c.level], ['Mode', c.mode], ['Dates', `${fmtDate(c.fromDate)} to ${fmtDate(c.toDate)}`],
        ['Proceedings indexed', c.proceedingsIndexed], ['Funding', c.funding], ['Registration Fee', inr(c.registrationFee)],
        ['Amount Claimed', c.amountClaimed ? inr(c.amountClaimed) : '—'], ['Award', c.award || '—'], ['Certificate', file(c, 'certificateName', c.certificateName)]];
    },
  },
  awards: {
    kind: 'awards', label: 'Honour / Award', plural: 'Honours & Awards', entryPath: '/awards/entry', viewPath: '/awards',
    typeOf: (r) => (r as Honour).category, typeOptions: AWARD_CATEGORIES,
    title: (r) => (r as Honour).title,
    columns: [
      { key: 'by', label: 'Conferred by', value: (r) => (r as Honour).awardedBy },
      { key: 'level', label: 'Level', value: (r) => (r as Honour).level },
      { key: 'date', label: 'Received', value: (r) => (r as Honour).awardDate, render: (r) => fmtDate((r as Honour).awardDate) },
    ],
    details: (r) => {
      const a = r as Honour;
      return [['Category', a.category], ['Honour / Award', a.title], ['Conferred by', a.awardedBy], ['Level', a.level], ['Date received', fmtDate(a.awardDate)],
        ['Citation', a.citation || '—'], ['Prize / Honorarium', a.prizeAmount ? inr(a.prizeAmount) : '—'], ['Certificate', file(a, 'certificateName', a.certificateName)], ['Photos', <PhotoStrip r={a} names={a.photos ?? []} />]];
    },
  },
  ipr: {
    kind: 'ipr', label: 'Intellectual Property', plural: 'Intellectual Property', entryPath: '/ipr/entry', viewPath: '/ipr',
    typeOf: (r) => (r as IntellectualProperty).ipType, typeOptions: IP_TYPES,
    title: (r) => (r as IntellectualProperty).title,
    columns: [
      { key: 'stage', label: 'IP Status', value: (r) => (r as IntellectualProperty).stage },
      { key: 'appno', label: 'Application / Reg. No.', value: (r) => (r as IntellectualProperty).applicationNumber },
      { key: 'date', label: 'Filed', value: (r) => (r as IntellectualProperty).filingDate, render: (r) => fmtDate((r as IntellectualProperty).filingDate) },
    ],
    details: (r) => {
      const x = r as IntellectualProperty;
      return [['Type of IP', ipTypeLabel(x)], ['Title', x.title], ['Brief description', x.description || '—'], ['Status', x.stage],
        ['Application / registration number', x.applicationNumber], ['Filing date', fmtDate(x.filingDate)], ['Grant / registration date', x.grantDate ? fmtDate(x.grantDate) : '—'],
        ['Office / country', x.office], ['Registered owner / applicant', x.owner === 'Other' ? x.ownerOther || 'Other' : x.owner], ['Funding source / sponsor', x.funding || '—'],
        ['Licensed or commercialised?', x.licensed ? `Yes — ${x.licensee}` : 'No'], ['Co-inventors / co-creators', x.coOwners || '—'],
        ['Filing receipt / registration certificate', file(x, 'documentName', x.documentName)], ['Funding or ownership agreement', x.agreementName ? file(x, 'agreementName', x.agreementName) : '—'],
        ['Declaration', x.declared ? 'Confirmed: the information is accurate and all co-inventors / co-creators are listed.' : 'Not confirmed']];
    },
  },
  students: {
    kind: 'students', label: 'Student Collaboration', plural: 'Student Collaborations', entryPath: '/students/entry', viewPath: '/students',
    typeOf: (r) => (r as StudentCollaboration).collaborationType, typeOptions: STUDENT_COLLAB_TYPES,
    title: (r) => (r as StudentCollaboration).title,
    columns: [
      { key: 'student', label: 'Student', value: (r) => (r as StudentCollaboration).studentName },
      { key: 'degree', label: 'Degree', value: (r) => (r as StudentCollaboration).degree },
      { key: 'role', label: 'Role', value: (r) => (r as StudentCollaboration).role },
      { key: 'work', label: 'Progress', value: (r) => (r as StudentCollaboration).workStatus },
      { key: 'from', label: 'From', value: (r) => (r as StudentCollaboration).fromDate, render: (r) => fmtDate((r as StudentCollaboration).fromDate) },
    ],
    details: (r) => {
      const s = r as StudentCollaboration;
      return [['Student', s.studentName], ['Enrolment / roll number', s.enrolmentNumber || '—'], ['Degree', s.degree], ['Programme', s.programme || '—'],
        ['Kind of collaboration', s.collaborationType], ['Your role', s.role], ['Project / thesis title', s.title],
        ['Period', `${fmtDate(s.fromDate)} to ${s.toDate ? fmtDate(s.toDate) : 'now'}`], ['Progress', s.workStatus],
        ['Outcomes', s.outcome || '—'], ['Related UniRise records', s.linkedRecords || '—'], ['Proof', s.documentName ? file(s, 'documentName', s.documentName) : '—']];
    },
  },
  industry: {
    kind: 'industry', label: 'Industry Project', plural: 'Industry Projects', entryPath: '/industry/entry', viewPath: '/industry',
    typeOf: (r) => (r as IndustryProject).projectType, typeOptions: INDUSTRY_PROJECT_TYPES,
    title: (r) => (r as IndustryProject).title,
    columns: [
      { key: 'company', label: 'Company', value: (r) => (r as IndustryProject).company },
      { key: 'role', label: 'Role', value: (r) => (r as IndustryProject).role },
      { key: 'amount', label: 'Value', value: (r) => (r as IndustryProject).amount, render: (r) => ((r as IndustryProject).amount ? inr((r as IndustryProject).amount) : '—'), num: true },
      { key: 'work', label: 'Progress', value: (r) => (r as IndustryProject).workStatus },
      { key: 'from', label: 'From', value: (r) => (r as IndustryProject).fromDate, render: (r) => fmtDate((r as IndustryProject).fromDate) },
    ],
    details: (r) => {
      const p = r as IndustryProject;
      return [['Company / organisation', p.company], ['Sector', p.sector || '—'], ['Project type', p.projectType], ['Project title', p.title], ['Description', p.description || '—'],
        ['Your role', p.role], ['Project value', p.amount ? inr(p.amount) : '—'], ['Period', `${fmtDate(p.fromDate)} to ${p.toDate ? fmtDate(p.toDate) : 'now'}`],
        ['Progress', p.workStatus], ['Company contact', p.contactPerson || '—'], ['Deliverables / outcomes', p.outcome || '—'],
        ['MoU / work order / agreement', file(p, 'agreementName', p.agreementName)]];
    },
  },
};

/** Common leading/trailing columns for every list. */
export function listColumns(db: DB, kind: EntityKind, opts: { showOwner: boolean }): Column<AnyRecord>[] {
  const cfg = ENTITIES[kind];
  const byId = new Map(db.faculty.map((f) => [f.id, f]));
  return [
    { key: 'id', label: 'ID', value: (r) => r.id, className: 'nowrap' },
    { key: 'type', label: kind === 'conferences' ? 'Participation' : kind === 'seedMoney' || kind === 'awards' ? 'Category' : kind === 'ipr' ? 'Type of IP' : kind === 'students' ? 'Collaboration' : 'Type', value: (r) => cfg.typeOf(r) },
    { key: 'title', label: kind === 'conferences' ? 'Conference' : kind === 'awards' ? 'Honour / Award' : kind === 'students' ? 'Project / Thesis' : kind === 'industry' ? 'Project' : 'Title', value: (r) => cfg.title(r), className: 'title-cell' },
    ...(opts.showOwner ? [
      { key: 'owner', label: 'Faculty', value: (r: AnyRecord) => byId.get(r.facultyId)?.name ?? r.facultyId, className: 'nowrap' },
      { key: 'dept', label: 'Department', value: (r: AnyRecord) => byId.get(r.facultyId)?.department ?? '' },
    ] : []),
    ...cfg.columns,
    { key: 'status', label: 'Status', value: (r) => statusLabel(r), render: (r) => <StatusBadge status={r.status} history={r.history} /> },
  ];
}

export const recordDate = dateOf;
