import { Suspense, useEffect, useMemo, useState } from 'react';
import { lazyPart } from '../../lib/lazyPart';
import { Link, useSearchParams } from 'react-router-dom';
import { DataTable, Field, Input, PageTitle, Panel, Select, Tabs, useToast } from '../../components/ui';
import type { Column } from '../../components/ui';
import { CHECK_BADGE, CHECK_LABEL } from '../../lib/doi';
import type { PublicationCheck } from '../../lib/doi';
import { ENTITIES, listColumns } from '../../lib/entities';
import { adminApi, creditedFaculty, reloadData, useStore, visible } from '../../lib/store';
import { dateOf, forAnalysis, creditedServing } from '../../lib/analytics';
import type { AnyRecord, EntityKind } from '../../lib/types';
import { STATUS_LABEL, STATUSES } from '../../lib/types';
import { RecordDetail } from './RecordDetail';
import { focusMatcher, RecordInsights } from '../../components/insights';
import type { Focus } from '../../components/insights';
import type { Conference, Grant } from '../../lib/types';
import { GRANT_OUTCOMES } from '../../lib/types';
import { inUnit, unitFieldLabel, unitOptions } from '../../lib/org';

const ConferenceMap = lazyPart(() => import('../../components/ConferenceMap'));

const TITLES: Record<EntityKind, string> = {
  publications: 'Publications', grants: 'Grants & Fellowships', seedMoney: 'Seed Money', fdps: 'Faculty Development Programmes', conferences: 'Conferences', awards: 'Honours & Awards', ipr: 'Intellectual Property',
  students: 'Student Collaborations', industry: 'Industry Projects',
};

/** Faculty see the short name in their own heading ("My FDPs"), matching their menu. */
const MY_TITLES: Partial<Record<EntityKind, string>> = { fdps: 'FDPs' };

export function RecordView({ kind }: { kind: EntityKind }) {
  const { db, user } = useStore();
  const [params] = useSearchParams();
  const cfg = ENTITIES[kind];
  const isFaculty = user?.role === 'faculty';
  const [scope, setScope] = useState<'mine' | 'all'>(isFaculty ? 'mine' : 'all');
  const empty = { type: '', id: '', status: params.get('status') ?? '', title: '', person: params.get('faculty') ?? '', dept: params.get('dept') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', level: '', grantStatus: params.get('grantStatus') ?? '' };
  const [form, setForm] = useState(empty);
  const [applied, setApplied] = useState(empty);
  const [openId, setOpenId] = useState<string | null>(null);
  // ID and date range sit under "More filters" unless one of them is in use.
  const [more, setMore] = useState(!!(empty.from || empty.to));
  const set = (k: keyof typeof empty) => (v: string) => setForm({ ...form, [k]: v });

  const rows = useMemo(() => {
    const byId = new Map(db.faculty.map((f) => [f.id, f]));
    let list = visible(kind) as AnyRecord[];
    if (isFaculty && scope === 'mine') list = list.filter((r) => creditedFaculty(kind, r).includes(user!.facultyId!));
    if (isFaculty && scope === 'all') list = list.filter((r) => r.status === 'Approved');
    const q = applied;
    return list.filter((r) => {
      const credited = creditedFaculty(kind, r).map((id) => byId.get(id)).filter(Boolean);
      if (q.type && cfg.typeOf(r) !== q.type) return false;
      if (q.id && !r.id.toLowerCase().includes(q.id.trim().toLowerCase())) return false;
      if (q.status && r.status !== q.status) return false;
      if (q.title && !cfg.title(r).toLowerCase().includes(q.title.trim().toLowerCase())) return false;
      if (q.person) {
        const s = q.person.trim().toLowerCase();
        if (!credited.some((f) => f!.id.toLowerCase() === s || f!.name.toLowerCase().includes(s))) return false;
      }
      if (q.dept && !credited.some((f) => inUnit(db.settings, q.dept, f!.department))) return false;
      if (q.grantStatus && kind === 'grants' && (r as Grant).outcome !== q.grantStatus) return false;
      if (q.level && kind === 'conferences' && ((r as Conference).level === 'International' ? 'International' : 'National') !== q.level) return false;
      const d = dateOf(kind, r);
      if (q.from && d < q.from) return false;
      if (q.to && d > q.to) return false;
      return true;
    }).sort((a, b) => dateOf(kind, b).localeCompare(dateOf(kind, a)));
  }, [db, kind, applied, scope, isFaculty, user, cfg]);

  // Analytics count approved records only (2026-12-31): the table also lists drafts, entries waiting for review and
  // rejected entries, and those must not add to totals, hours, funding or charts.
  // A faculty member's own figures count only work done while they were here (2026-12-31); colleagues' joining dates are
  // not sent to faculty, so the check is on their own.
  const analysed = useMemo(() => forAnalysis(db, kind, rows).filter((r) => r.status === 'Approved' && (!isFaculty || scope !== 'mine' || creditedServing(db, kind, r).includes(user!.facultyId!))), [db, kind, rows, isFaculty, scope, user]);
  // A bar clicked in the analytics narrows the table; a new search starts again from everything.
  const [focus, setFocus] = useState<Focus | null>(null);
  useEffect(() => setFocus(null), [applied, scope, kind]);
  const match = useMemo(() => focusMatcher(kind, db), [kind, db]);
  const tableRows = focus ? rows.filter((r) => match(r, focus)) : rows;

  // The Office sees each paper's automatic check (Verified, Needs a look, DOI not found) next to its status (2026-12-15).
  const [checks, setChecks] = useState<Record<string, PublicationCheck>>({});
  const showChecks = user?.role === 'office' && (kind === 'publications' || kind === 'conferences');
  useEffect(() => {
    if (!showChecks) return;
    let live = true;
    adminApi<Record<string, PublicationCheck>>('GET', `/office/approvals/${kind}/checks`).then((c) => { if (live) setChecks(c); }).catch(() => {});
    return () => { live = false; };
  }, [showChecks, kind, db]);
  const checkOf = (id: string) => { const c = checks[id]; return c && c.current ? c : undefined; };
  const checkColumn: Column<AnyRecord>[] = showChecks ? [{
    key: 'check', label: 'Automatic check', value: (r) => { const c = checkOf(r.id); return c ? CHECK_LABEL[c.status] : ''; },
    render: (r) => { const c = checkOf(r.id); return c ? <span className={`badge ${CHECK_BADGE[c.status]}`}>{CHECK_LABEL[c.status]}</span> : <span className="muted">—</span>; },
  }] : [];

  const pendingMine = isFaculty ? (db[kind] as AnyRecord[]).filter((r) => r.facultyId === user!.facultyId && (r.status === 'Draft' || r.status === 'Rework')) : [];

  return (
    <>
      <PageTitle sub={isFaculty ? 'Everything you have entered, in every status. Open an entry to see its progress and the Office of Research’s comments.' : user?.role === 'office' ? 'All entries from every faculty member, in every status.' : 'Approved records only, verified by the Office of Research.'}>{isFaculty ? `My ${MY_TITLES[kind] ?? TITLES[kind]}` : TITLES[kind]}</PageTitle>
      {isFaculty && pendingMine.length > 0 && (
        <Panel title="Entries Pending Action" boxed size="wide">
          <DataTable rows={pendingMine} columns={listColumns(db, kind, { showOwner: false })} rowKey={(r) => r.id} onRowClick={(r) => setOpenId(r.id)} pageSize={5} />
        </Panel>
      )}
      <Panel title="Search" size="wide" actions={isFaculty ? <>{kind === 'publications' && <Link className="btn sm secondary" to="/publications/import">Import from ORCID</Link>}<Link className="btn sm" to={cfg.entryPath}>+ Add {cfg.label}</Link></> : undefined}>
        {isFaculty && (
          <Tabs value={scope} onChange={setScope} tabs={[
            { id: 'mine', label: `My ${cfg.plural}` },
          ]} />
        )}
        <form className="grid" onSubmit={(e) => { e.preventDefault(); setApplied(form); }}>
          <Field label={kind === 'conferences' ? 'Participation' : kind === 'seedMoney' || kind === 'awards' ? 'Category' : kind === 'ipr' ? 'Type' : kind === 'students' ? 'Kind of collaboration' : kind === 'industry' ? 'Project type' : `${cfg.label} Entry Type`}>
            <Select value={form.type} onChange={set('type')} options={cfg.typeOptions} placeholder="ALL" />
          </Field>
          {(isFaculty || user?.role === 'office') && <Field label="Approval Status"><Select value={form.status} onChange={set('status')} options={STATUSES.map((x) => ({ value: x, label: STATUS_LABEL[x] }))} placeholder="ALL" /></Field>}
          <Field label="Title"><Input value={form.title} onChange={set('title')} /></Field>
          {(!isFaculty || scope === 'all') && <Field label="Author / Faculty" hint="Name or employee code"><Input value={form.person} onChange={set('person')} /></Field>}
          {(!isFaculty || scope === 'all') && <Field label={unitFieldLabel(db.settings)}><Select value={form.dept} onChange={set('dept')} options={unitOptions(db.settings)} placeholder="ALL" /></Field>}
          {kind === 'grants' && <Field label="Grant Status" hint="Applied, Ongoing or Completed"><Select value={form.grantStatus} onChange={set('grantStatus')} options={[...GRANT_OUTCOMES]} placeholder="ALL" /></Field>}
          {kind === 'conferences' && <Field label="Conference type"><Select value={form.level} onChange={set('level')} options={['National', 'International']} placeholder="ALL" /></Field>}
          {more && <>
            <Field label={`${cfg.label} ID`}><Input value={form.id} onChange={set('id')} /></Field>
            <Field label="From date"><input type="date" value={form.from} onChange={(e) => set('from')(e.target.value)} /></Field>
            <Field label="To date"><input type="date" value={form.to} onChange={(e) => set('to')(e.target.value)} /></Field>
          </>}
          <div className="span4 btn-row search-actions">
            <button className="btn" type="submit">Search</button>
            <button className="btn secondary" type="button" onClick={() => { setForm({ ...empty, status: '', person: '', dept: '', from: '', to: '', level: '', grantStatus: '' }); setApplied({ ...empty, status: '', person: '', dept: '', from: '', to: '', level: '', grantStatus: '' }); }}>Clear</button>
            <button className="link-btn more-filters" type="button" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Fewer filters' : 'More filters: ID and dates'}</button>
          </div>
        </form>
      </Panel>
      {kind === 'conferences'
        ? <Suspense fallback={<div className="panel wide insights"><p className="muted">Loading map…</p></div>}><ConferenceMap rows={analysed as Conference[]} listed={rows.length} db={db} /></Suspense>
        : <RecordInsights key={kind} kind={kind} rows={analysed} listed={rows.length} db={db} focus={focus} onFocus={setFocus} />}
      <Panel size="wide">
        <DataTable rows={tableRows} columns={[...listColumns(db, kind, { showOwner: !isFaculty || scope === 'all' }), ...checkColumn]} rowKey={(r) => r.id}
          onRowClick={(r) => setOpenId(r.id)} exportName={cfg.plural} empty={`No ${cfg.plural.toLowerCase()} match the search.`} />
        {kind === 'publications' && user?.role === 'office' && <CitationsNote />}
        {user?.role !== 'office' && <p className="note">{isFaculty ? 'Click a row to see the full details and the Office of Research’s comments, edit a draft or submit it for approval.' : kind === 'publications' ? 'Accepted entries only: Verified automatically against Crossref and OpenAlex, or Approved by the Office of Research. Click a row to see the full details.' : 'Approved entries only (verified by the Office of Research). Click a row to see the full details.'}</p>}
      </Panel>
      {openId && <RecordDetail kind={kind} id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

/** Where the Citations column comes from, and a way for the Office to count again now (2026-12-16). */
function CitationsNote() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    try {
      const r = await adminApi<{ papers: number; found: number }>('POST', '/office/citations/refresh');
      await reloadData();
      toast(`Citations counted for ${r.found} of ${r.papers} publications with a DOI.`);
    } catch (e) { toast(e instanceof Error ? e.message : 'Citations could not be counted. Try again later.'); }
    finally { setBusy(false); }
  };
  return (
    <p className="note">Citations are counted automatically from OpenAlex by each paper’s DOI, once a day. Faculty citation totals, h-index and i10-index on profiles are worked out from them.{' '}
      <button type="button" className="link-btn" disabled={busy} onClick={refresh}>{busy ? 'Counting…' : 'Count again now'}</button></p>
  );
}
