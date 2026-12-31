import { beforeEach, describe, expect, it } from 'vitest';
import { academicYearOf, academicYearRange, creditedServing, dateOf, facultyStats, servedOn, studentsGuided, forAnalysis, grantProgress, joinPresent, scoreRecord, uniqueCounts } from './analytics';
import { toCsv } from './csv';
import * as rules from './domain';
import type { Actor } from './domain';
import { REPORTS, runReport } from './reports';
import { naacTables, nirfTables } from './accreditation';
import { createSeed, placeholderName } from './seed';
import { conferenceFromDoi, normalizeDoi, publicationFromDoi, samePerson } from './doi';
import { supervisionHere, supervisionProblem, tenureProblem, boundsErrors, boundsProblem, daysInclusive, dobProblem, idProblem, isAutoVerified, statusLabel, yearsProblem } from './types';
import { inUnit, unitOptions } from './org';
import { DEMO_INSTITUTIONS } from './demo';
const createSeedXyz = () => DEMO_INSTITUTIONS.find((d) => d.inst.slug === 'xyz')!.seed;
import type { DB, Fdp, Grant, Publication } from './types';

let db: DB;
const mgmt: Actor = { userId: 'm', name: 'Dean', role: 'management' };
const office: Actor = { userId: 'o', name: 'Office of Research', role: 'office' };
const fac = (id: string): Actor => ({ userId: id, name: id, role: 'faculty', facultyId: id });
const fdp = (): Record<string, unknown> => ({
  role: 'Attended', programmeType: 'FDP', title: 'Test FDP', organiser: 'NPTEL', sponsoredBy: '', mode: 'Online', level: 'National',
  fromDate: '2026-08-01', toDate: '2026-08-05', hours: 30, outcome: '', certificateName: 'c.pdf',
});
const find = (kind: 'fdps', id: string) => db[kind].find((x) => x.id === id)!;

beforeEach(() => { db = createSeed(); });

describe('workflow rules', () => {
  it('faculty create and submit; only the Office of Research approves; approved entries are locked', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'fdps', fdp(), true);
    expect(find('fdps', id).status).toBe('Submitted');
    expect(() => rules.review(db, fac('EMP1002'), 'fdps', id, 'Approved', '')).toThrow(/Office of Research/);
    expect(() => rules.review(db, mgmt, 'fdps', id, 'Approved', '')).toThrow(/Office of Research/);
    rules.review(db, office, 'fdps', id, 'Approved', '');
    expect(find('fdps', id).status).toBe('Approved');
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...find('fdps', id) }, false)).toThrow(/approved/);
  });

  it('rework and reject need a remark; rework re-opens editing', () => {
    const id = rules.saveRecord(db, fac('EMP1002'), 'fdps', fdp(), true);
    expect(() => rules.review(db, office, 'fdps', id, 'Rework', '  ')).toThrow(/remark/);
    rules.review(db, office, 'fdps', id, 'Rework', 'Attach certificate');
    rules.saveRecord(db, fac('EMP1002'), 'fdps', { ...find('fdps', id), hours: 24 }, true);
    expect(find('fdps', id).status).toBe('Submitted');
    expect(find('fdps', id).history.map((h) => h.action)).toContain('Resubmitted');
  });

  it('ignores workflow fields sent by the client', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...fdp(), status: 'Approved', facultyId: 'EMP1009', history: [] }, false);
    const r = find('fdps', id);
    expect(r.status).toBe('Draft');
    expect(r.facultyId).toBe('EMP1001');
    expect(r.history[0].action).toBe('Created');
  });

  it('faculty cannot set grant funding outcomes', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'grants', {
      unit: 'Indian Grant', grantType: 'Research Project', title: 'T', agency: 'DST', appliedDate: '2026-08-01', appliedAmount: 100000, durationMonths: 12,
      investigators: [{ kind: 'Faculty', code: 'EMP1001', name: 'A', role: 'PI', institution: '', department: '', sharePct: 100 }],
      outcome: 'Ongoing', sanctionedAmount: 9e9, receivedAmount: 9e9,
    }, false);
    const g = db.grants.find((x) => x.id === id)!;
    expect(g.outcome).toBe('Applied');
    expect(g.sanctionedAmount).toBe(0);
  });

  it('faculty cannot edit, delete or see another person’s private entry', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'fdps', fdp(), false);
    expect(() => rules.saveRecord(db, fac('EMP1003'), 'fdps', { ...find('fdps', id) }, false)).toThrow(/not found/);
    expect(() => rules.deleteRecord(db, fac('EMP1003'), 'fdps', id)).toThrow(/not found/);
    const scoped = rules.scopeFor(db, fac('EMP1003'));
    expect(scoped.fdps.some((x) => x.id === id)).toBe(false);
  });

  it('only drafts can be deleted', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'fdps', fdp(), true);
    expect(() => rules.deleteRecord(db, fac('EMP1001'), 'fdps', id)).toThrow(/drafts/);
  });

  it('server-side checks: investigator shares, own authorship, duplicate DOI', () => {
    const base = { unit: 'Indian Grant', grantType: 'Research Project', title: 'T', agency: 'DST', appliedDate: '2026-08-01', appliedAmount: 100000, durationMonths: 12 };
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'grants', { ...base, investigators: [{ kind: 'Faculty', code: 'EMP1001', name: 'A', role: 'PI', sharePct: 60 }] }, false)).toThrow(/100%/);
    const doi = db.publications[0].doi;
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'publications', {
      entryType: 'Journal Article', title: 'X', venue: 'J', year: 2025, doi, authors: [{ kind: 'Faculty', code: 'EMP1001', name: 'A' }],
    }, false)).toThrow(/already entered/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'publications', {
      entryType: 'Journal Article', title: 'X', venue: 'J', year: 2025, doi: '10.5555/not-mine', authors: [{ kind: 'Faculty', code: 'EMP1002', name: 'B' }],
    }, false)).toThrow(/listed as one of the authors/);
  });

  it('the Office sets the seed money limit and whether a publication needs its full text', () => {
    db.settings.seedMoneyWindowOpen = true;
    const seed = { category: 'Faculty', title: 'S', abstract: 'A', appliedDate: '2026-12-01', requestedAmount: 600000, investigators: [{ kind: 'Faculty', code: 'EMP1001', name: 'A', role: 'PI', sharePct: 100 }] };
    const paper = { entryType: 'Journal Article', title: 'No full text', venue: 'J', year: 2025, doi: '10.5555/no-full-text', authors: [{ kind: 'Faculty', code: 'EMP1001', name: 'A' }] };
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'seedMoney', seed, true)).toThrow(/between ₹1 and ₹5,00,000/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'publications', paper, true)).toThrow(/Upload the full text/);
    expect(() => rules.saveSettings(db, office, { ...db.settings, limits: { seedMoneyMax: 0, pdfRequired: true } })).toThrow(/seed money limit/);
    rules.saveSettings(db, office, { ...db.settings, limits: { seedMoneyMax: 750000, pdfRequired: false } });
    expect(db.settings.limits).toEqual({ seedMoneyMax: 750000, pdfRequired: false });
    expect(rules.saveRecord(db, fac('EMP1001'), 'seedMoney', seed, true)).toBeTruthy();
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'seedMoney', { ...seed, requestedAmount: 750001 }, true)).toThrow(/₹7,50,000/);
    expect(rules.saveRecord(db, fac('EMP1001'), 'publications', paper, true)).toBeTruthy();
  });

  it('management cannot create entries; faculty cannot change settings or others’ biodata', () => {
    expect(() => rules.saveRecord(db, mgmt, 'fdps', fdp(), false)).toThrow(/faculty/);
    expect(() => rules.saveSettings(db, fac('EMP1001'), db.settings)).toThrow(/Office of Research/);
    expect(() => rules.saveSettings(db, mgmt, db.settings)).toThrow(/Office of Research/);
    expect(() => rules.addNotice(db, mgmt, 'x', 'y')).toThrow(/Office of Research/);
  });

  it('management is read-only: no faculty edits, profile edits or grant outcomes', () => {
    const f = db.faculty.find((x) => x.id === 'EMP1001')!;
    expect(() => rules.saveFaculty(db, mgmt, { ...f, designation: 'Professor' })).toThrow(/Office of Research/);
    expect(() => rules.saveFaculty(db, fac('EMP1001'), { ...f, designation: 'Professor' })).toThrow(/Office of Research/);
    expect(() => rules.proposeProfileChange(db, mgmt, { biodata: db.biodata[0], contact: f }, true)).toThrow(/faculty member/);
    const g = db.grants.find((x) => x.status === 'Approved')!;
    expect(() => rules.updateGrantOutcome(db, mgmt, g.id, { outcome: 'Completed', sanctionDate: '', sanctionedAmount: 0, receivedAmount: 0 })).toThrow(/Office of Research/);
    // Ongoing and Completed grants need the sanction date and amount: the progress bar is worked out from them.
    expect(() => rules.updateGrantOutcome(db, office, g.id, { outcome: 'Completed', sanctionDate: '', sanctionedAmount: 0, receivedAmount: 0 })).toThrow(/sanction date/);
    expect(() => rules.updateGrantOutcome(db, office, g.id, { outcome: 'Ongoing', sanctionDate: '2999-01-01', sanctionedAmount: 100000, receivedAmount: 0 })).toThrow(/future/);
    rules.updateGrantOutcome(db, office, g.id, { outcome: 'Completed', sanctionDate: '2024-01-15', sanctionedAmount: 100000, receivedAmount: 100000 });
    expect(db.grants.find((x) => x.id === g.id)!.outcome).toBe('Completed');
  });

  it('profile updates wait for the Office of Research; returned or rejected updates never change the approved profile', () => {
    const f = db.faculty.find((x) => x.id === 'EMP1001')!;
    const before = structuredClone(db.biodata.find((x) => x.facultyId === 'EMP1001')!);
    const b = rules.normalizeBiodata(before);
    const contact = { email: f.email, phone: '9000000000', orcid: f.orcid, scopusId: f.scopusId };
    expect(() => rules.proposeProfileChange(db, fac('EMP1001'), { biodata: b, contact: f }, true)).toThrow(/Nothing has changed/);
    expect(() => rules.proposeProfileChange(db, fac('EMP1001'), { biodata: { ...b, photo: 'data:image/jpeg;base64,' + 'A'.repeat(400_000) }, contact: f }, true)).toThrow(/too large/);
    const id = rules.proposeProfileChange(db, fac('EMP1001'), { biodata: { ...b, summary: 'New biography' }, contact }, true);
    const pending = db.profileChanges.find((c) => c.id === id)!;
    expect(pending.status).toBe('Submitted');
    expect(pending.changed).toEqual(expect.arrayContaining(['Biography', 'Phone']));
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.summary).toBe(before.summary);
    expect(rules.scopeFor(db, mgmt).profileChanges).toEqual([]);
    expect(rules.scopeFor(db, fac('EMP1002')).profileChanges).toEqual([]);
    expect(() => rules.reviewProfileChange(db, mgmt, id, 'Approved', '')).toThrow(/Office of Research/);
    rules.reviewProfileChange(db, office, id, 'Rework', 'Add your ORCID');
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.summary).toBe(before.summary);
    // editing the returned update reuses it; approval then applies it
    expect(rules.proposeProfileChange(db, fac('EMP1001'), { biodata: { ...b, summary: 'New biography' }, contact }, true)).toBe(id);
    rules.reviewProfileChange(db, office, id, 'Approved', '');
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.summary).toBe('New biography');
    expect(db.faculty.find((x) => x.id === 'EMP1001')!.phone).toBe('9000000000');
    const rej = rules.proposeProfileChange(db, fac('EMP1001'), { biodata: { ...b, summary: 'Wrong' }, contact }, true);
    rules.reviewProfileChange(db, office, rej, 'Rejected', 'Not accurate');
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.summary).toBe('New biography');
  });
});

describe('honours and awards', () => {
  const honour = (): Record<string, unknown> => ({ category: 'Award', title: 'Young Scientist Award', awardedBy: 'DST', level: 'National', awardDate: '2026-08-15', citation: '', prizeAmount: 25000, certificateName: 'c.pdf' });

  it('go through the same approval workflow and stay private to their owner', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'awards', { ...honour(), status: 'Approved' }, true);
    const rec = db.awards.find((x) => x.id === id)!;
    expect(id).toMatch(/^AWD/);
    expect(rec.status).toBe('Submitted');
    expect(rules.scopeFor(db, fac('EMP1002')).awards.some((x) => x.id === id)).toBe(false);
    rules.review(db, office, 'awards', id, 'Approved', '');
    expect(db.awards.find((x) => x.id === id)!.status).toBe('Approved');
  });

  it('reject future dates, unknown categories and missing fields', () => {
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'awards', { ...honour(), awardDate: '2999-01-01' }, false)).toThrow(/after it has been received/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'awards', { ...honour(), category: 'Made up' }, false)).toThrow(/category/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'awards', { ...honour(), awardedBy: ' ' }, false)).toThrow(/Conferred by/);
  });

  it('approved honours count for the faculty member and score by level', () => {
    const f = { from: '2026-08-01', to: '2026-08-31', department: '' };
    const before = facultyStats(db, f).find((s) => s.faculty.id === 'EMP1001')!;
    const id = rules.saveRecord(db, fac('EMP1001'), 'awards', { ...honour(), level: 'International' }, true);
    rules.review(db, office, 'awards', id, 'Approved', '');
    const after = facultyStats(db, f).find((s) => s.faculty.id === 'EMP1001')!;
    expect(after.awards).toBe(before.awards + 1);
    expect(after.score - before.score).toBeCloseTo(db.settings.weights.awardInternational);
    expect(uniqueCounts(db, f).awards.some((x) => x.id === id)).toBe(true);
  });
});

describe('intellectual property', () => {
  const patent = (): Record<string, unknown> => ({ ipType: 'Patent', ipTypeOther: '', title: 'A system for testing', description: 'A test invention.', stage: 'Filed', applicationNumber: '202641100001', filingDate: '2026-08-10', grantDate: '', office: 'Indian Patent Office', owner: 'University', ownerOther: '', funding: '', licensed: false, licensee: '', coOwners: '', documentName: 'r.pdf', agreementName: '', declared: true });

  it('is entered by faculty, approved only by the Office of Research, and shown to management once approved', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'ipr', patent(), true);
    expect(id).toMatch(/^IPR/);
    expect(db.ipr.find((x) => x.id === id)!.status).toBe('Submitted');
    expect(() => rules.saveRecord(db, mgmt, 'ipr', patent(), false)).toThrow(/faculty/);
    expect(rules.scopeFor(db, mgmt).ipr.some((x) => x.id === id)).toBe(false);
    expect(rules.scopeFor(db, fac('EMP1002')).ipr.some((x) => x.id === id)).toBe(false);
    expect(() => rules.review(db, mgmt, 'ipr', id, 'Approved', '')).toThrow(/Office of Research/);
    rules.review(db, office, 'ipr', id, 'Approved', '');
    expect(rules.scopeFor(db, mgmt).ipr.some((x) => x.id === id)).toBe(true);
  });

  it('checks the form: type, description length, status, dates, owner, licence partner, duplicates, attachment and declaration', () => {
    const save = (x: Record<string, unknown>, submit = false) => rules.saveRecord(db, fac('EMP1001'), 'ipr', { ...patent(), ...x }, submit);
    expect(() => save({ ipType: 'Utility model' })).toThrow(/type of IP/);
    expect(() => save({ ipType: 'Other' })).toThrow(/type of IP \(other\)/);
    expect(() => save({ description: Array(51).fill('word').join(' ') })).toThrow(/50 words/);
    expect(() => save({ stage: 'Granted' })).toThrow(/status/);
    expect(() => save({ filingDate: '2999-01-01' })).toThrow(/after it has been filed/);
    expect(() => save({ grantDate: '2026-01-01' })).toThrow(/before the filing date/);
    expect(() => save({ office: ' ' })).toThrow(/Office \/ country/);
    expect(() => save({ owner: 'Nobody' })).toThrow(/owner/);
    expect(() => save({ licensed: true })).toThrow(/Partner name/);
    expect(() => save({ documentName: '' }, true)).toThrow(/filing receipt/);
    expect(() => save({ declared: false }, true)).toThrow(/declaration/);
    save({ applicationNumber: 'DUP-1' });
    expect(() => save({ applicationNumber: 'dup-1', ipType: 'Design' })).toThrow(/already entered/);
    expect(save({ ipType: 'Other', ipTypeOther: 'Plant variety', stage: 'Granted / Registered', applicationNumber: 'PV-1', grantDate: '2026-09-01', owner: 'Joint', licensed: true, licensee: 'A seed company' })).toMatch(/^IPR/);
  });

  it('approved patents count for the faculty member and score as granted or filed', () => {
    const f = { from: '2026-08-01', to: '2026-08-31', department: '' };
    const before = facultyStats(db, f).find((s) => s.faculty.id === 'EMP1001')!;
    const id = rules.saveRecord(db, fac('EMP1001'), 'ipr', { ...patent(), applicationNumber: 'SCORE-1', stage: 'Granted / Registered', grantDate: '2026-09-01' }, true);
    rules.review(db, office, 'ipr', id, 'Approved', '');
    const after = facultyStats(db, f).find((s) => s.faculty.id === 'EMP1001')!;
    expect(after.ipr).toBe(before.ipr + 1);
    expect(after.patents).toBe(before.patents + 1);
    expect(after.score - before.score).toBeCloseTo(db.settings.weights.patentGranted);
    expect(uniqueCounts(db, f).ipr.some((x) => x.id === id)).toBe(true);
  });

  it('older IP records are brought up to the form fields without losing what was entered', () => {
    const old = { id: 'IPR1', facultyId: 'EMP1001', status: 'Approved', createdAt: '', updatedAt: '', history: [], ipType: 'Copyright', title: 'T', stage: 'Registered', applicationNumber: 'SW-1', filingDate: '2024-01-01', registrationNumber: 'SW-1/2025', grantDate: '2025-01-01', country: 'India', office: 'Copyright Office', coOwners: '', description: '', documentName: 'c.pdf' };
    const x = rules.normalizeIp(old as never);
    expect(x.stage).toBe('Granted / Registered');
    expect(x.office).toBe('Copyright Office, India');
    expect(x.owner).toBe('University');
    expect('country' in x || 'registrationNumber' in x).toBe(false);
  });
});

describe('what faculty receive', () => {
  it('own records in any state, colleagues’ approved publications only, no colleague biodata or contact details', () => {
    const me = 'EMP1005';
    const s = rules.scopeFor(db, fac(me));
    for (const p of s.publications) expect(p.status === 'Approved' || rules.creditedFaculty('publications', p).includes(me)).toBe(true);
    for (const k of ['grants', 'seedMoney', 'fdps', 'conferences'] as const) for (const r of s[k]) expect(rules.creditedFaculty(k, r)).toContain(me);
    expect(s.biodata.map((b) => b.facultyId)).toEqual([me]);
    expect(s.faculty.filter((f) => f.id !== me).every((f) => !f.phone)).toBe(true);
  });
});

describe('expert-finder profile fields and the public directory', () => {
  const contactOf = (id: string) => { const f = db.faculty.find((x) => x.id === id)!; return { email: f.email, phone: f.phone, orcid: f.orcid, scopusId: f.scopusId }; };
  it('are checked, go through approval, and only then appear', () => {
    const b = rules.normalizeBiodata(structuredClone(db.biodata.find((x) => x.facultyId === 'EMP1001')!));
    const save = (x: Partial<typeof b>) => rules.proposeProfileChange(db, fac('EMP1001'), { biodata: { ...b, ...x }, contact: contactOf('EMP1001') }, true);
    expect(() => save({ links: { ...b.links, linkedin: 'http://linkedin.com/in/x' } })).toThrow(/https/);
    expect(() => save({ media: [{ headline: 'H', outlet: 'O', date: '2026-01-01', url: 'javascript:alert(1)' }] })).toThrow(/Media links/);
    const id = save({
      primaryInterest: 'Edge computing', availableForMedia: !b.availableForMedia, office: 'Block A · Room 1',
      teaching: [{ code: 'CSE1', title: 'Distributed systems', level: 'Postgraduate' }, { code: '', title: '', level: '' }],
      supervision: [{ name: 'Scholar Z1', degree: 'Made-up', status: 'Current', year: '2025', topic: 'T' }],
      engagement: [{ type: 'Editorial board', role: 'Associate Editor', organisation: 'A journal', from: '2024', to: 'Present' }],
      highlights: ['publications:PUB1', 'not a key', 'ipr:IPR2', 'grants:G1', 'awards:AWD3', 'publications:PUB4', 'publications:PUB5', 'publications:PUB6'],
    });
    const pending = db.profileChanges.find((c) => c.id === id)!;
    expect(pending.changed).toEqual(expect.arrayContaining(['Primary interest', 'Available for media comment', 'Teaching', 'Supervision', 'Engagement', 'Office location', 'Highlights']));
    expect(pending.biodata.teaching).toHaveLength(1);
    expect(pending.biodata.supervision[0].degree).toBe('PhD');
    expect(pending.biodata.highlights.length).toBeLessThanOrEqual(6);
    expect(pending.biodata.highlights).not.toContain('not a key');
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.primaryInterest ?? '').not.toBe('Edge computing');
    rules.reviewProfileChange(db, office, id, 'Approved', '');
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.primaryInterest).toBe('Edge computing');
  });

});

describe('analytics', () => {
  it('academic year boundaries follow the configured start month', () => {
    expect(academicYearOf('2026-05-31', 6)).toBe('2025-26');
    expect(academicYearOf('2026-06-01', 6)).toBe('2026-27');
    expect(academicYearRange('2026-27', 6)).toEqual({ from: '2026-06-01', to: '2027-05-31' });
    expect(academicYearRange('2026', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('a co-authored paper is credited to both authors but counted once for the institution', () => {
    const a = db.faculty[0], b = db.faculty[1];
    const p: Publication = {
      id: 'PUBX', facultyId: a.id, status: 'Approved', createdAt: '', updatedAt: '', history: [], entryType: 'Journal Article', category: 'Research Article',
      title: 'Shared', doi: 'x', month: 'Jul', year: 2030, issn: '', venue: 'J', indexing: 'Scopus', quartile: 'Q1', impactFactor: 1, erfRelated: false,
      projectReference: '', openAccess: false, pdfName: 'x.pdf',
      authors: [{ kind: 'Faculty', code: a.id, name: a.name, institution: '', department: '', email: '' }, { kind: 'Faculty', code: b.id, name: b.name, institution: '', department: '', email: '' }],
    };
    db.publications.push(p);
    const f = { from: '2030-01-01', to: '2030-12-31', department: '' };
    expect(uniqueCounts(db, f).pubs).toHaveLength(1);
    const stats = facultyStats(db, f);
    expect(stats.find((s) => s.faculty.id === a.id)!.publications).toBe(1);
    expect(stats.find((s) => s.faculty.id === b.id)!.publications).toBe(1);
  });

  it('only approved entries count, and scores follow the weights', () => {
    const stats = facultyStats(db, { from: '', to: '', department: '' });
    // Current faculty only: FDPs of former faculty stay on record but are not part of current performance.
    const current = new Set(db.faculty.filter((f) => f.active).map((f) => f.id));
    const hours = db.fdps.filter((x) => x.status === 'Approved' && current.has(x.facultyId)).reduce((a, x) => a + x.hours, 0);
    expect(stats.reduce((a, s) => a + s.fdpHours, 0)).toBe(hours);
    const w = db.settings.weights;
    expect(scoreRecord('fdps', { ...(fdp() as unknown as Fdp), role: 'Organised' }, w)).toBe(w.fdpOrganised);
  });
});

describe('reports', () => {
  it('group totals count unique records; every report runs', () => {
    const ctx = { db, byId: new Map(db.faculty.map((f) => [f.id, f])) };
    const recs = db.publications.filter((p) => p.status === 'Approved');
    const res = runReport(REPORTS.find((r) => r.id === 'pub-emp-count')!, recs, ctx);
    expect(res.total![1]).toBe(recs.length);
    for (const def of REPORTS) expect(() => runReport(def, db[def.kind], ctx)).not.toThrow();
  });
});

describe('csv', () => {
  it('quotes commas and neutralises formulas', () => {
    expect(toCsv(['a', 'b'], [['x,y', '=SUM(A1)'], [-5, 'ok']])).toBe('a,b\r\n"x,y",\'=SUM(A1)\r\n-5,ok');
  });
});

describe('management scope and researcher profiles', () => {
  it('management receives approved records only, without review remarks', () => {
    const id = rules.saveRecord(db, fac('EMP1001'), 'fdps', fdp(), true);
    const seen = rules.scopeFor(db, mgmt);
    for (const k of ['publications', 'grants', 'seedMoney', 'fdps', 'conferences', 'awards'] as const) {
      expect((seen[k] as { status: string }[]).every((r) => r.status === 'Approved')).toBe(true);
    }
    expect(seen.fdps.some((x) => x.id === id)).toBe(false);
    expect(seen.publications.every((p) => p.history.every((h) => !h.remark))).toBe(true);
  });

  it('Google Scholar metrics are kept as entered, blank means not available, and changes are stamped', () => {
    const b = rules.normalizeBiodata(db.biodata.find((x) => x.facultyId === 'EMP1001')!);
    expect(b.scholar.citations).toBeNull();
    const f = db.faculty.find((x) => x.id === 'EMP1001')!;
    const save = (bio: typeof b) => rules.reviewProfileChange(db, office, rules.proposeProfileChange(db, fac('EMP1001'), { biodata: bio, contact: f }, true), 'Approved', '');
    save({ ...b, googleScholar: 'https://scholar.google.com/citations?user=abc', scholar: { ...b.scholar, citations: 420, hIndex: 11, i10Index: 13 } });
    const saved = db.biodata.find((x) => x.facultyId === 'EMP1001')!;
    expect(saved.scholar).toMatchObject({ citations: 420, hIndex: 11, i10Index: 13, updatedBy: 'EMP1001' });
    expect(saved.scholar.updatedAt).not.toBe('');
    expect(() => save({ ...saved, scholar: { ...saved.scholar, hIndex: 40 } })).toThrow(/h-index/);
    expect(() => save({ ...saved, googleScholar: 'https://example.com/me' })).toThrow(/scholar.google/);
    save({ ...saved, scholar: { ...saved.scholar, citations: null, hIndex: null, i10Index: null } });
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.scholar.citations).toBeNull();
  });

  it('SDGs are limited to goals 1-17 and the sample data never invents metrics or photos', () => {
    const b = rules.normalizeBiodata(db.biodata.find((x) => x.facultyId === 'EMP1001')!);
    const f = db.faculty.find((x) => x.id === 'EMP1001')!;
    rules.reviewProfileChange(db, office, rules.proposeProfileChange(db, fac('EMP1001'), { biodata: { ...b, sdgs: [3, 3, 0, 18, 9] }, contact: f }, true), 'Approved', '');
    expect(db.biodata.find((x) => x.facultyId === 'EMP1001')!.sdgs).toEqual([3, 9]);
    const fresh = createSeed();
    expect(fresh.biodata.every((x) => x.scholar.citations === null && x.photo === '')).toBe(true);
    // Placeholder names only (John Doe, Jane Doe, ...), in order; first.last@ the institution's domain; unique; titles match.
    fresh.faculty.forEach((f, n) => {
      const p = placeholderName(n);
      expect(f.name).toBe(p.name);
      expect(f.email).toBe(`${p.name.toLowerCase().replace(/ /g, '.')}@abc.edu.in`);
      if (f.title !== 'Dr.') expect(f.title).toBe(p.female ? 'Ms.' : 'Mr.');
    });
    expect(new Set(fresh.faculty.map((f) => f.email)).size).toBe(fresh.faculty.length);
  });
});

describe('schools of a university', () => {
  const depts = ['Physics', 'Chemistry', 'Commerce'];
  it('every department belongs to exactly one school, and names are unique', () => {
    expect(rules.cleanSchools([], depts)).toEqual([]);
    expect(rules.cleanSchools([{ name: 'Sciences', departments: ['Chemistry', 'Physics'] }, { name: 'Commerce', departments: ['Commerce'] }], depts))
      .toEqual([{ name: 'Sciences', departments: ['Physics', 'Chemistry'] }, { name: 'Commerce', departments: ['Commerce'] }]); // institution's order
    expect(() => rules.cleanSchools([{ name: 'Sciences', departments: ['Physics', 'Chemistry'] }], depts)).toThrow(/Choose a school for “Commerce”/);
    expect(() => rules.cleanSchools([{ name: 'A', departments: depts }, { name: 'B', departments: ['Physics'] }], depts)).toThrow(/belongs to one school/);
    expect(() => rules.cleanSchools([{ name: 'A', departments: depts }, { name: 'a', departments: [] }], depts)).toThrow(/two schools/);
    expect(() => rules.cleanSchools([{ name: '', departments: depts }], depts)).toThrow(/needs a name/);
    expect(() => rules.cleanSchools([{ name: 'A', departments: [...depts, 'Law'] }], depts)).toThrow(/not one of the institution's departments/);
  });
  it('a filter can name a school: its departments count, others do not', () => {
    const xyz = createSeed({ ...createSeedXyz() });
    const s = xyz.settings;
    expect(inUnit(s, '', 'Physics')).toBe(true);
    expect(inUnit(s, 'school:School of Sciences', 'Chemistry')).toBe(true);
    expect(inUnit(s, 'school:School of Sciences', 'Commerce')).toBe(false);
    expect(inUnit(s, 'Physics', 'Chemistry')).toBe(false);
    const all = uniqueCounts(xyz, { from: '', to: '', department: '' }).pubs.length;
    const parts = s.schools!.map((x) => uniqueCounts(xyz, { from: '', to: '', department: `school:${x.name}` }).pubs.length);
    // Each school's count is at most the whole; a paper co-authored across schools counts in each school, once overall.
    parts.forEach((n) => expect(n).toBeLessThanOrEqual(all));
    expect(parts.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(all);
    expect(unitOptions(s).filter((o) => typeof o !== 'string' && o.value.startsWith('school:')).length).toBe(3);
    expect(unitOptions(createSeed().settings)).toEqual(createSeed().settings.departments); // no schools: plain departments
  });
});

describe('former faculty are in the database, not in any analysis', () => {
  it('records count only when they credit a current faculty member', () => {
    const db = createSeed();
    const former = new Set(db.faculty.filter((f) => !f.active).map((f) => f.id));
    expect(former.size).toBe(3); // retired, resigned, transferred in the sample data
    const only = db.publications.filter((p) => rules.creditedFaculty('publications', p).every((id) => former.has(id)));
    const shared = db.publications.filter((p) => { const ids = rules.creditedFaculty('publications', p); return ids.some((id) => former.has(id)) && ids.some((id) => !former.has(id)); });
    expect(only.length).toBeGreaterThan(0);
    const counted = forAnalysis(db, 'publications', db.publications);
    expect(counted.some((p) => only.includes(p))).toBe(false);           // only former faculty: left out
    expect(shared.every((p) => counted.includes(p))).toBe(true);           // shared with a current colleague: counts for them
    expect(counted.length).toBe(db.publications.length - only.length);
    // Reports run on the same rule: no row for a former faculty member.
    const def = REPORTS.find((r) => r.id === 'pub-emp-count')!;
    const res = runReport(def, forAnalysis(db, 'publications', db.publications.filter((p) => p.status === 'Approved')), { db, byId: new Map(db.faculty.map((f) => [f.id, f])) });
    expect(JSON.stringify(res).includes('EMP1009')).toBe(false);
  });
});

describe('education order', () => {
  it('lists the latest qualification first, by year and then by degree level', async () => {
    const { latestFirst } = await import('./types');
    const q = (degree: string, year: string) => ({ degree, specialization: '', institution: '', year });
    expect(latestFirst([q('B.E./B.Tech', '2005'), q('M.Tech/M.Sc/MBA', '2009'), q('Ph.D.', '2015')]).map((x) => x.degree)).toEqual(['Ph.D.', 'M.Tech/M.Sc/MBA', 'B.E./B.Tech']);
    expect(latestFirst([q('B.Sc', ''), q('M.Sc', ''), q('PhD', '')]).map((x) => x.degree)).toEqual(['PhD', 'M.Sc', 'B.Sc']);
    expect(latestFirst([q('Diploma', ''), q('MBA', '2012')]).map((x) => x.degree)).toEqual(['MBA', 'Diploma']);
  });
});

describe('accreditation reports (NAAC, NIRF)', () => {
  const base = (id: string, facultyId: string, status = 'Approved') => ({ id, facultyId, status, createdAt: '', updatedAt: '', history: [] });
  const author = (code: string) => ({ kind: 'Faculty', code, name: code, institution: '', department: '', email: '' });
  const inv = (code: string) => ({ kind: 'Faculty', code, name: code, role: 'PI', institution: '', department: 'Physics', sharePct: 100 });
  const pub = (id: string, entryType: string, year: number, indexing = 'Scopus', status = 'Approved', quartile = 'Q1') =>
    ({ ...base(id, 'EMP1001', status), entryType, category: '', title: id, doi: '', month: 'Aug', year, issn: '1234-5678', venue: 'J', indexing, quartile, impactFactor: 0, erfRelated: false, projectReference: '', openAccess: false, authors: [author('EMP1001')], pdfName: 'x.pdf' });
  const grant = (id: string, sanctionDate: string, source: string, amount: number, grantType = 'Research Project') =>
    ({ ...base(id, 'EMP1001'), unit: grantType === 'Consultancy' ? 'Consultancy' : 'Indian Grant', grantType, utn: '', title: id, description: '', callTitle: '', callSource: '', source, agency: `Agency ${id}`, agencyComment: '',
      appliedDate: '2020-01-01', appliedAmount: amount, durationMonths: 24, erfRelated: false, matchingGrant: false, contactNumber: '', outcome: 'Ongoing', sanctionDate, sanctionedAmount: amount, receivedAmount: amount / 2, investigators: [inv('EMP1001')], enclosures: [], otherRemarks: '' });
  const patent = (id: string, stage: string, filingDate: string, grantDate = '') =>
    ({ ...base(id, 'EMP1001'), ipType: 'Patent', ipTypeOther: '', title: id, description: '', stage, applicationNumber: id, filingDate, grantDate, office: 'IPO', owner: 'University', ownerOther: '', funding: '', licensed: false, licensee: '', coOwners: '', documentName: '', agreementName: '', declared: true });
  const set = (x: Partial<DB>) => Object.assign(db, { publications: [], grants: [], fdps: [], conferences: [], awards: [], ipr: [], seedMoney: [], ...x });

  it('NAAC: five academic years, government / non-government grants, papers and books per teacher, patents', () => {
    db.settings.academicYearStartMonth = 6; // June: 2024-25 runs June 2024 to May 2025
    set({
      grants: [grant('G1', '2024-07-01', 'Central Government', 1250000), grant('G2', '2025-03-01', 'Industry', 500000), grant('G3', '2019-07-01', 'Central Government', 900000),
        grant('C1', '2024-08-01', 'Industry', 300000, 'Consultancy')] as unknown as DB['grants'],
      publications: [pub('P1', 'Journal Article', 2024), pub('P2', 'Journal Article', 2024, 'Not Indexed'), pub('P3', 'Journal Article', 2024, 'Scopus', 'Submitted'),
        pub('B1', 'Book', 2023), pub('B2', 'Book Chapter', 2023), pub('B3', 'Conference Paper', 2022)] as unknown as DB['publications'],
      ipr: [patent('IP1', 'Published', '2023-07-10'), patent('IP2', 'Granted / Registered', '2021-07-01', '2024-09-01')] as unknown as DB['ipr'],
    });
    const teachers = db.faculty.filter((f) => f.active).length;
    const r = naacTables(db, '2024-25');
    expect(r.years).toEqual(['2020-21', '2021-22', '2022-23', '2023-24', '2024-25']);
    const t = (id: string) => r.tables.find((x) => x.id === id)!;
    const grants = t('naac-grants');
    expect(grants.rows[4]).toEqual(['2024-25', 2, 1, 1, 17.5]); // G1 + G2 (₹12.5 + 5 lakh); G3 is too old; consultancy is left out
    expect(grants.total).toEqual(['Total', 2, 1, 1, 17.5]);
    expect(t('naac-grant-list').rows.map((x) => x[0])).toEqual(['G1', 'G2']);
    const papers = t('naac-papers'); // a paper of August 2024 belongs to 2024-25 (years start in June)
    expect(papers.rows.find((x) => x[0] === '2024-25')).toEqual(['2024-25', 1, Math.round((1 / teachers) * 100) / 100]); // not the unindexed or unapproved ones
    expect(t('naac-paper-list').rows).toEqual([['P1', 'EMP1001', db.faculty.find((f) => f.id === 'EMP1001')!.department, 'J', 2024, '1234-5678', 'Scopus']]);
    const books = t('naac-books');
    expect(books.total!.slice(1, 5)).toEqual([1, 1, 1, 3]);
    expect(books.total![5]).toBe(Math.round((3 / teachers) * 100) / 100); // five-year total per teacher, not a sum of yearly ratios
    expect(t('naac-patents').total).toEqual(['Total', 2, 2, 1]); // IP1 filed 2023-24 (published); IP2 filed 2021-22, granted 2024-25 (a granted patent was also published)
  });

  it('NIRF: sponsored research and consultancy by financial year; patents by calendar year', () => {
    set({
      grants: [grant('G1', '2024-04-01', 'Central Government', 1000000), grant('G2', '2025-03-31', 'Industry', 400000), grant('G3', '2025-04-01', 'Industry', 200000),
        grant('C1', '2023-06-01', 'Industry', 300000, 'Consultancy')] as unknown as DB['grants'],
      ipr: [patent('IP1', 'Published', '2023-07-10'), patent('IP2', 'Granted / Registered', '2021-07-01', '2024-09-01')] as unknown as DB['ipr'],
    });
    const r = nirfTables(db, '2024-25', 2024);
    expect(r.fys).toEqual(['2022-23', '2023-24', '2024-25']);
    const t = (id: string) => r.tables.find((x) => x.id === id)!;
    expect(t('nirf-sponsored').rows[2]).toEqual(['2024-25', 2, 2, 1400000, 700000]); // April to March; G3 falls in 2025-26
    expect(t('nirf-consultancy').rows[1]).toEqual(['2023-24', 1, 1, 150000]);
    expect(t('nirf-patents').rows).toEqual([['2022', 0, 0], ['2023', 1, 0], ['2024', 0, 1]]);
  });

  it('the Office switches reports off and accreditation reports on; only valid report ids are kept', () => {
    rules.saveSettings(db, office, { ...db.settings, reports: { hidden: ['pub-oa', 'pub-oa', 'Bad Id!', 'grt-all'], naac: true, nirf: false } });
    expect(db.settings.reports).toEqual({ hidden: ['pub-oa', 'grt-all'], naac: true, nirf: false });
  });
});

describe('a faculty member with no designation', () => {
  it('shows no stray comma or dash next to the department', () => {
    expect(joinPresent(['', 'Biotechnology'])).toBe('Biotechnology');
    expect(joinPresent([undefined, 'Biotechnology'])).toBe('Biotechnology');
    expect(joinPresent(['Professor', 'Biotechnology'])).toBe('Professor, Biotechnology');
    expect(joinPresent(['F0012', ' '], ' · ')).toBe('F0012');
  });
});

describe('grant status and progress', () => {
  const g = (over: Partial<Grant>) => ({ outcome: 'Ongoing', sanctionDate: '2025-01-01', durationMonths: 24, sanctionedAmount: 1000000, receivedAmount: 250000, ...over }) as Grant;
  it('works out time through the term and funds received; only for Ongoing and Completed grants', () => {
    const p = grantProgress(g({}), '2026-01-01')!;
    expect([p.end, p.monthsDone, p.timePct, p.fundsPct, p.overdue]).toEqual(['2027-01-01', 12, 50, 25, false]);
    expect(grantProgress(g({}), '2027-06-01')!.overdue).toBe(true); // term over, not yet marked Completed
    expect(grantProgress(g({ outcome: 'Completed' }), '2025-06-01')!.timePct).toBe(100);
    expect(grantProgress(g({ outcome: 'Applied' }), '2026-01-01')).toBeNull();
    expect(grantProgress(g({ sanctionDate: '' }), '2026-01-01')).toBeNull();
  });
  it('the sample data has Applied, Ongoing, Completed and Not Sanctioned grants, and no old "Sanctioned" status', () => {
    const outcomes = new Set(createSeed().grants.map((x) => x.outcome as string));
    expect([...outcomes].sort()).toEqual(['Applied', 'Completed', 'Not Sanctioned', 'Ongoing']);
  });
});

describe('field limits (2026-12-08)', () => {
  it('date of birth must give an age from 25 to 80', () => {
    expect(dobProblem('', '2026-12-08')).toBe('');
    expect(dobProblem('2001-12-08', '2026-12-08')).toBe('');
    expect(dobProblem('2001-12-09', '2026-12-08')).toMatch(/between 25 and 80/);
    expect(dobProblem('1945-12-09', '2026-12-08')).toBe('');
    expect(dobProblem('1945-12-08', '2026-12-08')).toMatch(/between 25 and 80/);
    expect(dobProblem('1990-02-30', '2026-12-08')).toMatch(/valid date/);
    const b = rules.normalizeBiodata(db.biodata.find((x) => x.facultyId === 'EMP1001')!);
    const f = db.faculty.find((x) => x.id === 'EMP1001')!;
    expect(() => rules.proposeProfileChange(db, fac('EMP1001'), { biodata: { ...b, dob: '2015-01-01' }, contact: f }, true)).toThrow(/between 25 and 80/);
  });

  it('dates must be real and from 1950; money from 0 to ₹1,000 crore', () => {
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...fdp(), fromDate: '1949-12-31' }, false)).toThrow(/from 1950 onwards/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...fdp(), toDate: '2026-02-30' }, false)).toThrow(/real date/);
    const award = { category: 'Award', title: 'A', awardedBy: 'B', level: 'National', awardDate: '2026-01-01', certificateName: 'c.pdf' };
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'awards', { ...award, prizeAmount: 2e10 }, false)).toThrow(/1,000 crore/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'awards', { ...award, certificateName: '' }, true)).toThrow(/certificate/);
    expect(boundsErrors('awards', { ...award, prizeAmount: -1 })).toEqual({ prizeAmount: 'Prize amount cannot be negative.' });
  });

  it('grant duration, investigator shares, FDP hours and event length have sensible bounds', () => {
    const grant = { unit: 'Indian Grant', grantType: 'Research Project', title: 'T', agency: 'DST', appliedDate: '2026-08-01', appliedAmount: 100000, durationMonths: 12,
      investigators: [{ kind: 'Faculty', code: 'EMP1001', name: 'A', role: 'PI', sharePct: 100 }] };
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'grants', { ...grant, durationMonths: 0 }, false)).toThrow(/whole months/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'grants', { ...grant, durationMonths: 121 }, false)).toThrow(/whole months/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'grants', { ...grant, investigators: [{ kind: 'Faculty', code: 'EMP1001', name: 'A', role: 'PI', sharePct: 150 }, { kind: 'External', name: 'B', role: 'Co-I', sharePct: -50 }] }, false)).toThrow(/between 0% and 100%/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'grants', { ...grant, appliedDate: '2099-01-01' }, false)).toThrow(/future/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'grants', grant, true)).toThrow(/proposal document/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...fdp(), hours: 51 }, false)).toThrow(/10 hours per day/);
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...fdp(), fromDate: '2025-01-01', toDate: '2026-08-05' }, false)).toThrow(/at most a year/);
  });

  it('profile years, ORCID and Scopus ID formats', () => {
    expect(yearsProblem([{ year: '1949' }], 'Educational qualifications', ['year'], 2026)).toMatch(/row 1/);
    expect(yearsProblem([{ from: '2010', to: 'Present' }, { from: '2015', to: '2012' }], 'Experience', ['from', 'to'], 2026)).toMatch(/row 2: the end year/);
    expect(yearsProblem([{ from: '2010', to: '2027' }], 'Experience', ['from', 'to'], 2026)).toMatch(/or Present/);
    expect(idProblem('0000-0002-1825-0097', '57193456789')).toBe('');
    expect(idProblem('', 'AB123')).toMatch(/Scopus Author ID/);
  });

  it('the sample data meets every limit', () => {
    const d = createSeed();
    const today = new Date().toISOString().slice(0, 10), year = new Date().getFullYear();
    const kinds = ['publications', 'grants', 'seedMoney', 'fdps', 'conferences', 'awards', 'ipr', 'students', 'industry'] as const;
    for (const k of kinds) for (const r of d[k] as object[]) expect(boundsProblem(k, r), `${k} ${(r as { id: string }).id}`).toBe('');
    for (const g of d.grants) expect(g.durationMonths >= 1 && g.durationMonths <= 120, g.id).toBe(true);
    for (const f of d.fdps) expect(daysInclusive(f.fromDate, f.toDate) <= 366 && f.hours > 0 && f.hours <= daysInclusive(f.fromDate, f.toDate) * 10, f.id).toBe(true);
    for (const c of d.conferences) expect(daysInclusive(c.fromDate, c.toDate) <= 31, c.id).toBe(true);
    for (const p of d.publications) expect(p.impactFactor >= 0 && p.impactFactor <= 1000, p.id).toBe(true);
    for (const b of d.biodata) {
      expect(dobProblem(b.dob, today), b.facultyId).toBe('');
      expect(yearsProblem(b.qualifications, 'q', ['year'], year) || yearsProblem(b.experience, 'e', ['from', 'to'], year) || yearsProblem(b.memberships, 'm', ['since'], year)
        || yearsProblem(b.supervision, 's', ['year'], year) || yearsProblem(b.engagement, 'g', ['from', 'to'], year), b.facultyId).toBe('');
    }
    for (const f of d.faculty) expect(idProblem(f.orcid, f.scopusId), f.id).toBe('');
  });
});

describe('filling a publication in from its DOI (2026-12-14)', () => {
  it('recognises the faculty member and colleagues among the authors', () => {
    expect(samePerson({ name: 'R. K. Sharma' }, { name: 'Rajesh Kumar Sharma' })).toBe(true);
    expect(samePerson({ name: 'Anita Sharma' }, { name: 'Rajesh Sharma' })).toBe(false);
    expect(samePerson({ name: 'P. Nair', orcid: '0000-0002-1825-0097' }, { name: 'Priya Nair', orcid: '0000-0002-1825-0097' })).toBe(true);
    expect(samePerson({ name: 'Someone', orcid: '0000-0002-1825-0097' }, { name: 'Other', orcid: '0000-0002-1825-0097' })).toBe(false); // an ORCID alone is not enough (2026-12-15)
    const me = db.faculty.find((f) => f.id === 'EMP1001')!, colleague = db.faculty.find((f) => f.id === 'EMP1002')!;
    const self = { kind: 'Faculty' as const, code: me.id, name: `${me.title} ${me.name}`, institution: db.settings.institutionName, department: me.department, email: me.email };
    const r = db.publications.find((p) => p.facultyId === 'EMP1001')!;
    const found = { found: true, doi: '10.5555/x', entryType: 'Conference Paper' as const, title: 'A paper', venue: 'Proc. X', year: 2025, month: 3, issn: '12345679', openAccess: true, sources: ['Crossref', 'OpenAlex'],
      authors: [{ name: 'Jane External', orcid: '', institution: 'Another University', country: 'GB' }, { name: me.name, orcid: '', institution: '', country: 'IN' }, { name: colleague.name, orcid: '', institution: '', country: 'IN' }] };
    const { patch, filled, selfFound } = publicationFromDoi(found, r, self, db, true, 2026);
    expect(selfFound).toBe(true);
    expect(patch).toMatchObject({ doi: 'https://doi.org/10.5555/x', entryType: 'Conference Paper', quartile: 'NA', title: 'A paper', year: 2025, month: 'Mar', issn: '12345679', openAccess: true });
    expect(patch.authors!.map((a) => [a.kind, a.code])).toEqual([['External', ''], ['Faculty', 'EMP1001'], ['Faculty', 'EMP1002']]);
    expect(patch.authors![0].country).toBe('United Kingdom');
    expect(filled).toContain('3 authors');
    const notMe = publicationFromDoi({ ...found, authors: [found.authors[0]] }, r, self, db, false, 2026);
    expect(notMe.selfFound).toBe(false);
    expect(notMe.patch.authors![0].code).toBe('EMP1001'); // kept, first, for the faculty member to place
    expect(notMe.patch.entryType).toBeUndefined();         // an existing entry keeps its type
  });
});


describe('automatic checks: conference papers and Verified publications (2026-12-15)', () => {
  it('reads DOIs as the API does', () => {
    expect(normalizeDoi('https://doi.org/10.1109/ICC.2024.1234')).toBe('10.1109/icc.2024.1234');
    expect(normalizeDoi('doi: 10.1038/nature14539')).toBe('10.1038/nature14539');
    expect(normalizeDoi('https://example.com/paper')).toBe('');
  });
  it('fills a conference entry in from the event Crossref registers', () => {
    const f = { found: true, doi: '10.5555/c', title: 'Edge sensing', venue: 'Proceedings of ICFS', event: { name: 'Intl Conf on Field Sensing', place: 'Lyon, France', from: '2025-08-10', to: '2025-08-12' } };
    const { patch } = conferenceFromDoi(f, '2026-12-15');
    expect(patch).toMatchObject({ doi: 'https://doi.org/10.5555/c', paperTitle: 'Edge sensing', conferenceName: 'Intl Conf on Field Sensing', venue: 'Lyon', country: 'France', level: 'International', fromDate: '2025-08-10', toDate: '2025-08-12' });
    // no event registered: the proceedings name, no dates; dates in the future are left out
    expect(conferenceFromDoi({ ...f, event: null }, '2026-12-15').patch).toMatchObject({ conferenceName: 'Proceedings of ICFS' });
    expect(conferenceFromDoi(f, '2025-01-01').patch.fromDate).toBeUndefined();
  });
  it('shows a publication accepted by its check as Verified, and an Office approval as Approved', () => {
    const at = '2026-12-15T10:00:00Z';
    const verified = { status: 'Approved' as const, history: [{ at, by: 'F', action: 'Submitted' }, { at, by: 'Automatic check (Crossref, OpenAlex)', action: 'Verified' }] };
    const approved = { status: 'Approved' as const, history: [{ at, by: 'F', action: 'Submitted' }, { at, by: 'Office', action: 'Approved' }] };
    expect(isAutoVerified(verified)).toBe(true);
    expect(statusLabel(verified)).toBe('Verified');
    expect(statusLabel(approved)).toBe('Approved');
    expect(rules.managementHistory(verified.history).map((h) => h.action)).toEqual(['Verified']);
  });
});

describe('citation metrics from the papers in UniRise (2026-12-16)', () => {
  it('totals, h-index and i10-index over the counted papers', async () => {
    const { citationMetrics } = await import('./citations');
    const m = citationMetrics([{ citedBy: 25, citedAt: '2026-12-16T01:00:00Z' }, { citedBy: 10 }, { citedBy: 3 }, { citedBy: 2 }, { citedBy: 0 }, {}]);
    expect(m).toMatchObject({ citations: 40, hIndex: 3, i10Index: 2, counted: 5, papers: 6, updatedAt: '2026-12-16T01:00:00Z' });
    expect(citationMetrics([])).toMatchObject({ citations: 0, hIndex: 0, i10Index: 0, counted: 0 });
    expect(citationMetrics([{ citedBy: 1 }, { citedBy: 1 }]).hIndex).toBe(1);
  });

  it('sums impact, top papers, citations per year and open access over the counted papers', async () => {
    const { citationMetrics, fwciText } = await import('./citations');
    const m = citationMetrics([
      { citedBy: 30, fwci: 3, citedTop: 1, citesByYear: { 2026: 10, 2025: 8, 2010: 99 }, oaStatus: 'gold' },
      { citedBy: 12, fwci: 1.5, citedTop: 10, citesByYear: { 2026: 2 }, oaStatus: 'closed' },
      { citedBy: 1, oaStatus: 'green' }, {},
    ], 2026);
    expect(m).toMatchObject({ meanFwci: 2.25, fwciPapers: 2, top10: 2, top1: 1, openAccess: 2, oaKnown: 3 });
    expect(m.byYear).toHaveLength(10);
    expect(m.byYear[0]).toEqual({ year: 2017, citations: 0 });   // older years fall outside the ten shown
    expect(m.byYear.slice(-2)).toEqual([{ year: 2025, citations: 8 }, { year: 2026, citations: 12 }]);
    expect(citationMetrics([{ citedBy: 4 }], 2026)).toMatchObject({ meanFwci: null, byYear: [], oaKnown: 0 });
    expect(fwciText(2.46)).toBe('2.46: 2.5 times the world average for its field and year');
    expect(fwciText(1)).toMatch(/about the world average/);
    expect(fwciText(0.4)).toMatch(/below the world average/);
  });

  it('groups papers by OpenAlex topic and field, and counts papers per SDG', async () => {
    const { researchAreas, paperSdgCounts, topicText } = await import('./citations');
    const ai = { name: 'Neural Networks', subfield: 'Artificial Intelligence', field: 'Computer Science' };
    const a = researchAreas([{ topic: ai }, { topic: ai }, { topic: { name: 'COVID-19 Research', field: 'Medicine' } }, { topic: { name: 'Graph Mining', field: 'Computer Science' } }, {}]);
    expect(a.classified).toBe(4);
    expect(a.topics.map((t) => [t.name, t.papers])).toEqual([['Neural Networks', 2], ['COVID-19 Research', 1], ['Graph Mining', 1]]);
    expect(a.fields).toEqual([{ name: 'Computer Science', papers: 3 }, { name: 'Medicine', papers: 1 }]);
    expect(paperSdgCounts([{ paperSdgs: [3, 3, 9] }, { paperSdgs: [3] }, { paperSdgs: [18, 0] }, {}])).toEqual([{ n: 3, papers: 2 }, { n: 9, papers: 1 }]);
    expect(topicText(ai)).toBe('Neural Networks (Artificial Intelligence, Computer Science)');
    expect(topicText({ name: 'X' })).toBe('X');
  });
});

describe('students guided (student collaborations, 2026-12-31)', () => {
  it('counts each student once, guiding roles only, approved only, and only while the faculty member is here', async () => {
    const base = createSeed();
    const me = { ...base.faculty[0], joiningDate: '2018-08-01', exitDate: undefined };
    const d: DB = { ...base, faculty: [me] };
    const s = (o: Record<string, unknown>) => ({
      id: 'S', facultyId: me.id, status: 'Approved', studentName: 'A', enrolmentNumber: '', degree: 'PhD', programme: '', collaborationType: 'Thesis / Dissertation',
      role: 'Supervisor', title: '', fromDate: '2020-01-01', toDate: '', workStatus: 'Ongoing', outcome: '', linkedRecords: '', documentName: '', createdAt: '', updatedAt: '', history: [], ...o,
    }) as unknown as DB['students'][number];
    const rows = [
      s({ studentName: 'A' }),
      s({ studentName: 'a ', collaborationType: 'Patent / IP' }), // same student, second piece of work: counted once
      s({ studentName: 'B', workStatus: 'Completed', toDate: '2022-05-01' }),
      s({ studentName: 'C', role: 'Co-author / Collaborator' }), // not guiding
      s({ studentName: 'D', status: 'Submitted' }), // not approved yet
      s({ studentName: 'E', workStatus: 'Completed', fromDate: '2014-01-01', toDate: '2017-06-30' }), // before joining
      s({ studentName: 'F', role: 'Co-supervisor', workStatus: 'Completed', fromDate: '2016-01-01', toDate: '2019-03-01' }), // started before joining: not counted
      s({ studentName: 'G', role: 'Co-supervisor', workStatus: 'Completed', fromDate: '2018-08-01', toDate: '2021-03-01' }), // started on the joining day
    ];
    expect(studentsGuided(d, rows, '2026-12-31')).toEqual({ now: 1, done: 2 });
  });
});

describe('tenure: only work done while at this institution (2026-12-31)', () => {
  it('refuses an entry dated before the joining date, and accepts one from the joining day (or month, for papers)', () => {
    const me = db.faculty.find((f) => f.id === 'EMP1001')!;
    me.joiningDate = '2018-08-01';
    expect(() => rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...fdp(), fromDate: '2018-07-31', toDate: '2018-08-02' }, false)).toThrow(/before you joined this institution on 01\/08\/2018/);
    expect(rules.saveRecord(db, fac('EMP1001'), 'fdps', { ...fdp(), fromDate: '2018-08-01', toDate: '2018-08-05' }, false)).toMatch(/^FDP/);
    expect(tenureProblem('publications', { year: 2018, month: 'Jul' }, me.joiningDate)).toMatch(/publication date/);
    expect(tenureProblem('publications', { year: 2018, month: 'Aug' }, me.joiningDate)).toBe('');
    expect(tenureProblem('fdps', { fromDate: '2010-01-01' }, '')).toBe(''); // no joining date on file
  });

  it('counts a record only for the credited faculty who were here on its date', () => {
    expect(servedOn({ joiningDate: '2020-06-15' }, '2020-06-01', true)).toBe(true); // same month, for a paper
    expect(servedOn({ joiningDate: '2020-06-15' }, '2020-06-01')).toBe(false);
    expect(servedOn({ joiningDate: '2020-06-15', exitDate: '2024-03-31' }, '2024-04-01')).toBe(false);
    const p = db.publications.find((x) => x.status === 'Approved' && x.authors.some((a) => a.kind === 'Faculty' && a.code && a.code !== x.facultyId))!;
    const co = p.authors.find((a) => a.kind === 'Faculty' && a.code && a.code !== p.facultyId)!.code;
    const later = { ...db, faculty: db.faculty.map((f) => (f.id === co ? { ...f, joiningDate: `${p.year + 1}-01-01` } : f)) };
    expect(creditedServing(db, 'publications', p)).toContain(co);
    expect(creditedServing(later, 'publications', p)).not.toContain(co);
    expect(facultyStats(later, { from: '', to: '', department: '' }).find((x) => x.faculty.id === co)!.publications)
      .toBe(facultyStats(db, { from: '', to: '', department: '' }).find((x) => x.faculty.id === co)!.publications - 1);
  });

  it('the sample data has nothing from before anyone joined', () => {
    for (const d of [createSeed(), createSeed(createSeedXyz())]) {
      const by = new Map(d.faculty.map((f) => [f.id, f]));
      for (const k of ['publications', 'grants', 'seedMoney', 'fdps', 'conferences', 'awards', 'ipr', 'students', 'industry'] as const) {
        for (const r of d[k]) expect(rules.creditedFaculty(k, r).every((id) => !by.get(id) || servedOn(by.get(id), dateOf(k, r), k === 'publications')), `${r.id}`).toBe(true);
      }
      for (const b of d.biodata) expect(supervisionProblem(b.supervision, by.get(b.facultyId)?.joiningDate ?? ''), b.facultyId).toBe('');
    }
  });

  it('research supervision: scholars completed before the joining year are refused, and left out of the counts', () => {
    const rows = [
      { name: 'A', degree: 'PhD', status: 'Completed', year: '2016', topic: '' },
      { name: 'B', degree: 'PhD', status: 'Completed', year: '2019', topic: '' },
      { name: 'C', degree: 'PhD', status: 'Current', year: '2015', topic: '' },
    ];
    expect(supervisionProblem(rows, '2018-08-01')).toMatch(/A completed in 2016, before you joined this institution in 2018/);
    expect(supervisionProblem(rows.slice(1), '2018-08-01')).toBe('');
    const here = supervisionHere({ supervision: rows, phdGuided: 9, phdOngoing: 9 }, '2018-08-01');
    expect([here.list.map((x) => x.name), here.guided, here.ongoing]).toEqual([['B', 'C'], 1, 1]);
  });
});
