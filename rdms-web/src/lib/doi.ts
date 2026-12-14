import type { Author, DB, PubType, Publication } from './types';
import { MONTHS, PUB_TYPES } from './types';

/**
 * Filling in a publication from its DOI (2026-12-14). The API asks Crossref and OpenAlex (see PublicationLookup.java);
 * this turns the answer into form values: the details, and the authors, with this institution's faculty recognised.
 */
export interface DoiAuthor { name: string; orcid: string; institution: string; country: string }
export interface DoiFound {
  found: boolean; doi: string; entryType?: PubType | null; title?: string; venue?: string; year?: number | null; month?: number | null; issn?: string;
  openAccess?: boolean | null; publisher?: string; sources?: string[]; authors?: DoiAuthor[];
}

/** The status of the Office's automatic check of a publication (PublicationChecks.java). */
export type CheckStatus = 'Verified' | 'Review' | 'NotFound' | 'Unchecked';
export interface PublicationCheck {
  status: CheckStatus; doi: string; checkedAt: string; current: boolean;
  checks: { name: string; ok: boolean | null; detail: string }[];
  found: { title: string; venue: string; year: number | null; issns: string[]; entryType: string | null; authors: { name: string; orcid: string; institutions: string[] }[]; sources: string[] } | null;
}
export const CHECK_LABEL: Record<CheckStatus, string> = { Verified: 'Verified', Review: 'Needs a look', NotFound: 'DOI not found', Unchecked: 'Not checked' };
/** The badge style for each status (the workflow badges' colours). */
export const CHECK_BADGE: Record<CheckStatus, string> = { Verified: 'Approved', Review: 'Rework', NotFound: 'Rejected', Unchecked: 'Draft' };

/** Lower-case letters and digits, single-spaced, accents removed. */
export const norm = (s: string) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const TITLES = /^(dr|prof|mr|mrs|ms)\.?\s+/i;

/** Whether an author printed on a paper is this person: same ORCID, or same surname and first initial. */
export function samePerson(a: { name: string; orcid?: string }, person: { name: string; orcid?: string }) {
  if (a.orcid && person.orcid && a.orcid.toUpperCase() === person.orcid.toUpperCase()) return true;
  const p = norm(person.name.replace(TITLES, '')).split(' ').filter(Boolean), q = norm(a.name.replace(TITLES, '')).split(' ').filter(Boolean);
  if (!p.length || !q.length) return false;
  if (p[p.length - 1] === q[q.length - 1] && q[0][0] === p[0][0]) return true;
  const have = new Set(q); // names in another order ("Sharma Rajesh")
  return p.filter((w) => w.length > 1).every((w) => have.has(w));
}

const country = (code: string) => {
  if (!code) return '';
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ?? ''; } catch { return ''; }
};

/** The author rows: the faculty member's own row where they appear, other faculty of this institution as Faculty, everyone else External. */
export function authorsFromDoi(list: DoiAuthor[], self: Author, db: DB): { authors: Author[]; selfFound: boolean } {
  const me = db.faculty.find((f) => f.id === self.code);
  let selfFound = false;
  const authors = list.map((a): Author => {
    if (!selfFound && me && samePerson(a, { name: me.name, orcid: me.orcid })) { selfFound = true; return self; }
    const colleague = db.faculty.find((f) => f.id !== self.code && f.active !== false && ((a.orcid && f.orcid && a.orcid === f.orcid) || norm(f.name) === norm(a.name)));
    if (colleague) return { kind: 'Faculty', code: colleague.id, name: `${colleague.title} ${colleague.name}`, institution: db.settings.institutionName, department: colleague.department, email: colleague.email };
    return { kind: 'External', code: '', name: a.name, institution: a.institution, department: '', email: '', country: country(a.country) };
  });
  return { authors: selfFound ? authors : [self, ...authors], selfFound };
}

/** The form values from a DOI look-up, and the names of the fields filled in. The type changes only on a new entry. */
export function publicationFromDoi(f: DoiFound, r: Publication, self: Author, db: DB, isNew: boolean, thisYear: number): { patch: Partial<Publication>; filled: string[]; selfFound: boolean } {
  const patch: Partial<Publication> = { doi: `https://doi.org/${f.doi}` };
  const filled: string[] = [];
  if (isNew && f.entryType && (PUB_TYPES as readonly string[]).includes(f.entryType)) {
    patch.entryType = f.entryType;
    if (f.entryType !== 'Journal Article') patch.quartile = 'NA';
    filled.push('type');
  }
  if (f.title) { patch.title = f.title; filled.push('title'); }
  if (f.venue) { patch.venue = f.venue; filled.push((patch.entryType ?? r.entryType) === 'Journal Article' ? 'journal' : 'venue'); }
  if (f.year && f.year >= 1950 && f.year <= thisYear) { patch.year = f.year; filled.push('year'); }
  if (f.month && f.month >= 1 && f.month <= 12) { patch.month = MONTHS[f.month - 1]; filled.push('month'); }
  if (f.issn) { patch.issn = f.issn; filled.push('ISSN'); }
  if (typeof f.openAccess === 'boolean') { patch.openAccess = f.openAccess; filled.push('open access'); }
  let selfFound = true;
  if (f.authors?.length) {
    const a = authorsFromDoi(f.authors, self, db);
    patch.authors = a.authors;
    selfFound = a.selfFound;
    filled.push(`${f.authors.length} author${f.authors.length === 1 ? '' : 's'}`);
  }
  return { patch, filled, selfFound };
}
