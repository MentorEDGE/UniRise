import { academicYearOf, dateOf, forAnalysis, isSanctioned } from './analytics';
import type { Conference, DB, Faculty, Fdp, Grant, Honour, IntellectualProperty, Publication } from './types';
import { ipIsGranted } from './types';

/**
 * Accreditation reports (2026-12-01), each switched on per institution by the Office of Research:
 * NAAC Criterion III (Research, Innovations and Extension) year-wise over five academic years, and the research data
 * NIRF collects (sponsored research and consultancy by financial year, patents and publications by calendar year).
 * Built from approved records of current faculty, like every other report.
 */

export interface AccTable {
  id: string;
  title: string;
  note?: string;
  header: string[];
  rows: (string | number)[][];
  numeric: boolean[];
  money: boolean[];
  total?: (string | number)[];
}

/** A year label from its first calendar year: '2025-26', or '2025' when years start in January. */
export const yearLabel = (start: number, startMonth: number) => (startMonth === 1 ? String(start) : `${start}-${String((start + 1) % 100).padStart(2, '0')}`);

/** The n years (academic or financial) ending with `end`, oldest first. */
export function yearsEnding(end: string, startMonth: number, n: number): string[] {
  const last = Number(end.slice(0, 4));
  return Array.from({ length: n }, (_, i) => yearLabel(last - n + 1 + i, startMonth));
}

/** The year (academic or financial) containing today, and the one before it (the last completed year). */
export function currentYear(today: string, startMonth: number) { return academicYearOf(today, startMonth); }
export function lastCompletedYear(today: string, startMonth: number) { return yearLabel(Number(currentYear(today, startMonth).slice(0, 4)) - 1, startMonth); }

const lakh = (n: number) => Math.round(n / 1000) / 100; // ₹ in lakh, 2 decimals
const per = (n: number, teachers: number) => (teachers ? Math.round((n / teachers) * 100) / 100 : 0);
const sumBy = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + (f(r) || 0), 0);
const isGovernment = (g: Grant) => /government/i.test(g.source);
const isConsultancy = (g: Grant) => g.grantType === 'Consultancy' || g.unit === 'Consultancy';
const sanctionedOn = (g: Grant) => g.sanctionDate || g.appliedDate;
const pubDate = (p: Publication) => dateOf('publications', p); // its month and year
const isPatent = (x: IntellectualProperty) => x.ipType === 'Patent';
const published = (x: IntellectualProperty) => x.stage === 'Published' || ipIsGranted(x.stage);

function approved(db: DB) {
  const ok = <T extends { status: string }>(rows: T[]) => rows.filter((r) => r.status === 'Approved');
  return {
    pubs: forAnalysis(db, 'publications', ok(db.publications)),
    grants: forAnalysis(db, 'grants', ok(db.grants)),
    fdps: forAnalysis(db, 'fdps', ok(db.fdps)),
    confs: forAnalysis(db, 'conferences', ok(db.conferences)),
    awards: forAnalysis(db, 'awards', ok(db.awards)),
    ipr: forAnalysis(db, 'ipr', ok(db.ipr)),
  };
}

/** One row per year and a total row (sums; a per-teacher total is fixed by the caller). */
function yearTable(id: string, title: string, yearHeader: string, years: string[], cols: { label: string; of: (year: string) => number; money?: boolean }[], note?: string): AccTable {
  const rows = years.map((y) => [y, ...cols.map((c) => c.of(y))]);
  const total: (string | number)[] = ['Total', ...cols.map((_, i) => Math.round(sumBy(rows, (r) => Number(r[i + 1])) * 100) / 100)];
  return { id, title, note, header: [yearHeader, ...cols.map((c) => c.label)], rows, numeric: [false, ...cols.map(() => true)], money: [false, ...cols.map((c) => !!c.money)], total };
}

/** NAAC Criterion III, year-wise over the five academic years ending `end`. */
export function naacTables(db: DB, end: string): { years: string[]; teachers: number; tables: AccTable[] } {
  const sm = db.settings.academicYearStartMonth;
  const years = yearsEnding(end, sm, 5);
  const ay = (iso: string) => (iso ? academicYearOf(iso, sm) : '');
  const inRange = (iso: string) => years.includes(ay(iso));
  const teachers = db.faculty.filter((f) => f.active).length;
  const byId = new Map<string, Faculty>(db.faculty.map((f) => [f.id, f]));
  const a = approved(db);

  const projects = a.grants.filter((g) => isSanctioned(g) && !isConsultancy(g) && inRange(sanctionedOn(g)));
  const journals = a.pubs.filter((p) => p.entryType === 'Journal Article' && p.indexing !== 'Not Indexed' && inRange(pubDate(p)));
  const books = a.pubs.filter((p) => p.entryType === 'Book' && inRange(pubDate(p)));
  const chapters = a.pubs.filter((p) => p.entryType === 'Book Chapter' && inRange(pubDate(p)));
  const proceedings = a.pubs.filter((p) => p.entryType === 'Conference Paper' && inRange(pubDate(p)));
  const patents = a.ipr.filter(isPatent);
  const organisedFdps = a.fdps.filter((f: Fdp) => f.role === 'Organised' && inRange(f.fromDate));
  const organisedConfs = a.confs.filter((c: Conference) => c.participation === 'Organised' && inRange(c.fromDate));
  const awards = a.awards.filter((x: Honour) => inRange(x.awardDate));
  const pi = (g: Grant) => g.investigators.find((i) => i.role === 'PI');
  const deptOf = (id: string) => byId.get(id)?.department ?? '';
  const count = <T,>(rows: T[], date: (r: T) => string) => (y: string) => rows.filter((r) => ay(date(r)) === y).length;
  const perTeacherNote = `Per teacher uses the ${teachers} current full-time faculty in UniRise.`;

  const tables: AccTable[] = [
    yearTable('naac-grants', 'Grants received for research projects', 'Academic year', years, [
      { label: 'Projects sanctioned', of: count(projects, sanctionedOn) },
      { label: 'Government', of: (y) => projects.filter((g) => isGovernment(g) && ay(sanctionedOn(g)) === y).length },
      { label: 'Non-government', of: (y) => projects.filter((g) => !isGovernment(g) && ay(sanctionedOn(g)) === y).length },
      { label: 'Amount sanctioned (₹ lakh)', of: (y) => lakh(sumBy(projects.filter((g) => ay(sanctionedOn(g)) === y), (g) => g.sanctionedAmount)) },
    ], 'Sanctioned and completed projects, by sanction date. Consultancy is left out.'),
    {
      id: 'naac-grant-list', title: 'Research projects: details', header: ['Name of the project', 'Principal investigator', 'Department of the PI', 'Year of award', 'Amount sanctioned (₹)', 'Duration (months)', 'Funding agency', 'Type'],
      rows: [...projects].sort((x, z) => sanctionedOn(x).localeCompare(sanctionedOn(z))).map((g) => [g.title, pi(g)?.name ?? '', pi(g)?.department || deptOf(g.facultyId), ay(sanctionedOn(g)), g.sanctionedAmount, g.durationMonths || '', g.agency, isGovernment(g) ? 'Government' : 'Non-government']),
      numeric: [false, false, false, false, true, true, false, false], money: [false, false, false, false, true, false, false, false],
    },
    yearTable('naac-papers', 'Research papers in indexed journals, per teacher', 'Academic year', years, [
      { label: 'Journal papers (UGC CARE / Scopus / WoS)', of: count(journals, pubDate) },
      { label: 'Per teacher', of: (y) => per(count(journals, pubDate)(y), teachers) },
    ], perTeacherNote),
    {
      id: 'naac-paper-list', title: 'Research papers in indexed journals: details', header: ['Title of paper', 'Author(s)', 'Department of the teacher', 'Name of journal', 'Year of publication', 'ISSN', 'Indexing'],
      rows: [...journals].sort((x, z) => x.year - z.year || x.title.localeCompare(z.title)).map((p) => [p.title, p.authors.map((x) => x.name).join('; '), deptOf(p.facultyId), p.venue, p.year, p.issn, p.indexing]),
      numeric: [false, false, false, false, true, false, false], money: [false, false, false, false, false, false, false],
    },
    yearTable('naac-books', 'Books, chapters and conference proceedings, per teacher', 'Academic year', years, [
      { label: 'Books', of: count(books, pubDate) },
      { label: 'Chapters in edited volumes', of: count(chapters, pubDate) },
      { label: 'Papers in conference proceedings', of: count(proceedings, pubDate) },
      { label: 'Total', of: (y) => count(books, pubDate)(y) + count(chapters, pubDate)(y) + count(proceedings, pubDate)(y) },
      { label: 'Per teacher', of: (y) => per(count(books, pubDate)(y) + count(chapters, pubDate)(y) + count(proceedings, pubDate)(y), teachers) },
    ], perTeacherNote),
    yearTable('naac-patents', 'Patents', 'Academic year', years, [
      { label: 'Filed', of: count(patents.filter((x) => inRange(x.filingDate)), (x) => x.filingDate) },
      { label: 'Published', of: count(patents.filter((x) => published(x) && inRange(x.filingDate)), (x) => x.filingDate) },
      { label: 'Granted', of: count(patents.filter((x) => ipIsGranted(x.stage) && inRange(x.grantDate)), (x) => x.grantDate) },
    ], 'Filed and published are counted by filing date (UniRise records no publication date); granted by grant date.'),
    yearTable('naac-events', 'Workshops, seminars and conferences organised', 'Academic year', years, [
      { label: 'Workshops / FDPs organised', of: count(organisedFdps, (f) => f.fromDate) },
      { label: 'Conferences organised', of: count(organisedConfs, (c) => c.fromDate) },
      { label: 'Total', of: (y) => count(organisedFdps, (f) => f.fromDate)(y) + count(organisedConfs, (c) => c.fromDate)(y) },
    ]),
    yearTable('naac-awards', 'Awards and recognition for research', 'Academic year', years, [
      { label: 'International', of: (y) => awards.filter((x) => x.level === 'International' && ay(x.awardDate) === y).length },
      { label: 'National', of: (y) => awards.filter((x) => x.level === 'National' && ay(x.awardDate) === y).length },
      { label: 'State / institutional', of: (y) => awards.filter((x) => (x.level === 'State' || x.level === 'Institutional') && ay(x.awardDate) === y).length },
      { label: 'Total', of: count(awards, (x) => x.awardDate) },
    ]),
  ];
  // A per-teacher total is the five-year total divided by the teachers, not a sum of yearly ratios.
  for (const t of tables) {
    const i = t.header.indexOf('Per teacher');
    if (i > 0 && t.total) t.total[i] = per(Number(t.total[i - 1]), teachers);
  }
  return { years, teachers, tables };
}

/** NIRF research data: three financial years (April to March) ending `fyEnd`, three calendar years ending `calEnd`. */
export function nirfTables(db: DB, fyEnd: string, calEnd: number): { fys: string[]; calendar: number[]; tables: AccTable[] } {
  const fys = yearsEnding(fyEnd, 4, 3);
  const calendar = [calEnd - 2, calEnd - 1, calEnd];
  const fy = (iso: string) => (iso ? academicYearOf(iso, 4) : '');
  const a = approved(db);
  const sanctioned = a.grants.filter((g) => isSanctioned(g) && fys.includes(fy(sanctionedOn(g))));
  const sponsored = sanctioned.filter((g) => !isConsultancy(g));
  const consultancy = sanctioned.filter(isConsultancy);
  const inFy = (rows: Grant[], y: string) => rows.filter((g) => fy(sanctionedOn(g)) === y);
  const patents = a.ipr.filter(isPatent);
  const year = (iso: string) => Number(iso.slice(0, 4));
  const journals = a.pubs.filter((p) => p.entryType === 'Journal Article');
  const cal = calendar.map(String);
  return {
    fys, calendar,
    tables: [
      yearTable('nirf-sponsored', 'Sponsored research', 'Financial year', fys, [
        { label: 'Sponsored projects', of: (y) => inFy(sponsored, y).length },
        { label: 'Funding agencies', of: (y) => new Set(inFy(sponsored, y).map((g) => g.agency.trim().toLowerCase())).size },
        { label: 'Amount sanctioned (₹)', of: (y) => sumBy(inFy(sponsored, y), (g) => g.sanctionedAmount), money: true },
        { label: 'Amount received (₹)', of: (y) => sumBy(inFy(sponsored, y), (g) => g.receivedAmount), money: true },
      ], 'By sanction date. UniRise records the amount received per project, not per year, so it is shown in the year of sanction.'),
      yearTable('nirf-consultancy', 'Consultancy projects', 'Financial year', fys, [
        { label: 'Consultancy projects', of: (y) => inFy(consultancy, y).length },
        { label: 'Client organisations', of: (y) => new Set(inFy(consultancy, y).map((g) => g.agency.trim().toLowerCase())).size },
        { label: 'Amount received (₹)', of: (y) => sumBy(inFy(consultancy, y), (g) => g.receivedAmount), money: true },
      ], 'Grants of type or unit Consultancy, by sanction date.'),
      yearTable('nirf-patents', 'Patents', 'Calendar year', cal, [
        { label: 'Patents published', of: (y) => patents.filter((x) => published(x) && year(x.filingDate) === Number(y)).length },
        { label: 'Patents granted', of: (y) => patents.filter((x) => ipIsGranted(x.stage) && x.grantDate && year(x.grantDate) === Number(y)).length },
      ], 'Published is counted by filing year (UniRise records no publication date); granted by grant date.'),
      yearTable('nirf-publications', 'Publications (for checking)', 'Calendar year', cal, [
        { label: 'Scopus / WoS journal papers', of: (y) => journals.filter((p) => /Scopus|Web of Science|WoS/.test(p.indexing) && p.year === Number(y)).length },
        { label: 'In Q1 / Q2 journals', of: (y) => journals.filter((p) => (p.quartile === 'Q1' || p.quartile === 'Q2') && p.year === Number(y)).length },
        { label: 'All journal papers', of: (y) => journals.filter((p) => p.year === Number(y)).length },
      ], 'NIRF takes publication counts from Scopus and Web of Science itself; use this to check them.'),
    ],
  };
}
