import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { activityByYear, ActivitySpark, Avatar, nameParts, SdgIcon, splitList } from '../../components/research';
import { creditedFaculty } from '../../lib/domain';
import { downloadCsv } from '../../lib/csv';
import { useStore } from '../../lib/store';
import type { AnyRecord, Biodata, EntityKind, Faculty } from '../../lib/types';
import { SDGS } from '../../lib/types';
import { hasSchools, schoolOf } from '../../lib/org';
import { NO_DESIGNATION, forAnalysis } from '../../lib/analytics';

const PAGE = 24;
const SORTS = [
  { id: 'last', label: 'Last name (A–Z)' },
  { id: 'last-desc', label: 'Last name (Z–A)' },
  { id: 'first', label: 'First name (A–Z)' },
  { id: 'first-desc', label: 'First name (Z–A)' },
  { id: 'dept', label: 'Department' },
] as const;
type SortId = (typeof SORTS)[number]['id'];

/** pubTopics / pubSdgs: OpenAlex's topics and UN goals of the person's accepted papers (2026-12-17). */
interface Entry { f: Faculty; b?: Biodata; text: string; pubCount: number; industry: boolean; pubTopics: string[]; pubSdgs: number[] }

/** Who a search is for (Melbourne-style entry points); each maps to a filter on the profiles. */
const AVAIL: Record<string, { label: string; hint: string; test: (e: Entry) => boolean }> = {
  industry: { label: 'Industry partners', hint: 'Industry, advisory or licensing experience', test: (e) => e.industry },
  supervise: { label: 'Research supervision', hint: 'Open to taking on research students', test: (e) => !!e.b?.availableToSupervise },
  media: { label: 'Media comment', hint: 'Open to journalists\' requests', test: (e) => !!e.b?.availableForMedia },
  press: { label: 'Press coverage', hint: 'Already featured in news or media', test: (e) => (e.b?.media?.length ?? 0) > 0 },
};

/** Heading above the results, named like the tile or card that was clicked. */
const SHOWING: Record<string, string> = { supervise: 'Research supervisors', press: 'In the press', industry: 'Industry partners', media: 'Media experts' };

/** Faculty Search: read-only researcher discovery for Top-Level Management, with SDG, department and designation filters. */
export function FacultySearch() {
  const { db, user } = useStore();
  const isOffice = user?.role === 'office';
  const [params, setParams] = useSearchParams();
  const inactive = isOffice && params.get('inactive') === '1';
  const q = params.get('q') ?? '';
  const sdgs = (params.get('sdg') ?? '').split(',').map(Number).filter((n) => n >= 1 && n <= 17);
  const depts = params.getAll('dept');
  const schoolsSel = params.getAll('school'); // universities organised in schools
  const desigs = params.getAll('desig');
  const avail = params.getAll('avail').filter((a) => a in AVAIL);
  const sort = (SORTS.some((s) => s.id === params.get('sort')) ? params.get('sort') : 'last') as SortId;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [draft, setDraft] = useState(q);
  const [moreSdg, setMoreSdg] = useState(false);

  /** Updates the URL (so a search can be bookmarked or shared) and goes back to page 1. */
  const update = (fn: (p: URLSearchParams) => void, keepPage = false) => {
    const p = new URLSearchParams(params);
    fn(p);
    if (!keepPage) p.delete('page');
    setParams(p, { replace: true });
  };
  /** Brings the faculty list into view after the results update (below the sticky menu). */
  const toResults = scrollToResults;
  const toggle = (key: string, value: string) => update((p) => {
    const cur = p.getAll(key);
    p.delete(key);
    (cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value]).forEach((v) => p.append(key, v));
  });
  const toggleSdg = (n: number) => update((p) => {
    const next = sdgs.includes(n) ? sdgs.filter((x) => x !== n) : [...sdgs, n].sort((a, b) => a - b);
    if (next.length) p.set('sdg', next.join(',')); else p.delete('sdg');
  });

  // Everything a search can match: identity, department, profile text, SDGs, approved publication titles and their
  // OpenAlex topics.
  const entries = useMemo<Entry[]>(() => {
    const bio = new Map(db.biodata.map((b) => [b.facultyId, b]));
    const pubs = new Map<string, string[]>();
    const topics = new Map<string, Set<string>>();
    const goals = new Map<string, Set<number>>();
    for (const p of db.publications) {
      if (p.status !== 'Approved') continue;
      for (const id of creditedFaculty('publications', p)) {
        pubs.set(id, [...(pubs.get(id) ?? []), `${p.title} ${p.venue} ${p.topic ? `${p.topic.name} ${p.topic.subfield ?? ''} ${p.topic.field ?? ''}` : ''}`]);
        if (p.topic?.name) topics.set(id, (topics.get(id) ?? new Set()).add(p.topic.name));
        for (const n of p.paperSdgs ?? []) if (n >= 1 && n <= 17) goals.set(id, (goals.get(id) ?? new Set()).add(n));
      }
    }
    return db.faculty.map((f) => {
      const b = bio.get(f.id);
      const text = [f.title, f.name, f.id, f.email, f.designation, f.department, f.orcid, f.scopusId, b?.summary, b?.researchInterests, b?.expertise, b?.keywords, b?.primaryInterest, ...(b?.teaching ?? []).map((c) => `${c.code} ${c.title}`), ...(b?.engagement ?? []).map((x) => `${x.role} ${x.organisation}`),
        ...(b?.sdgs ?? []).map((n) => `sdg ${n} ${SDGS[n - 1].title}`), ...(pubs.get(f.id) ?? [])].join(' \n ').toLowerCase();
      const industry = (b?.engagement ?? []).some((x) => x.type === 'Industry / advisory') || (db.ipr ?? []).some((x) => x.status === 'Approved' && x.facultyId === f.id && x.licensed);
      const pubSdgs = [...(goals.get(f.id) ?? [])];
      return { f, b, text: `${text} \n ${pubSdgs.map((n) => `sdg ${n} ${SDGS[n - 1].title}`).join(' \n ').toLowerCase()}`, pubCount: pubs.get(f.id)?.length ?? 0, industry, pubTopics: [...(topics.get(f.id) ?? [])], pubSdgs };
    });
  }, [db]);

  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const base = entries.filter((e) => (inactive || e.f.active) && terms.every((t) => e.text.includes(t)));
  // A goal links a person through their profile or through an accepted paper OpenAlex maps to it.
  const hasSdg = (e: Entry, n: number) => !!e.b?.sdgs.includes(n) || e.pubSdgs.includes(n);
  const bySdg = (e: Entry) => !sdgs.length || sdgs.some((n) => hasSdg(e, n));
  const byDept = (e: Entry) => (!depts.length || depts.includes(e.f.department)) && (!schoolsSel.length || schoolsSel.includes(schoolOf(db.settings, e.f.department)));
  const byDesig = (e: Entry) => !desigs.length || desigs.includes(e.f.designation ?? '');
  const availCount = (a: string) => base.filter((e) => bySdg(e) && byDept(e) && byDesig(e) && AVAIL[a].test(e)).length;
  const byAvail = (e: Entry) => avail.every((a) => AVAIL[a].test(e));
  const results = base.filter((e) => bySdg(e) && byDept(e) && byDesig(e) && byAvail(e));
  // Each facet counts the faculty that would match if that option were ticked, given the other filters.
  const sdgCount = (n: number) => base.filter((e) => byDept(e) && byDesig(e) && byAvail(e) && hasSdg(e, n)).length;
  const deptCount = (d: string) => base.filter((e) => bySdg(e) && byDesig(e) && byAvail(e) && e.f.department === d).length;
  const schoolCount = (sc: string) => base.filter((e) => bySdg(e) && byDesig(e) && byAvail(e) && schoolOf(db.settings, e.f.department) === sc).length;
  // A blank designation is listed last, under a readable label, instead of as an empty checkbox.
  const designations = [...new Set(db.faculty.map((f) => f.designation ?? ''))].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
  const desigCount = (d: string) => base.filter((e) => bySdg(e) && byDept(e) && byAvail(e) && (e.f.designation ?? '') === d).length;

  const sorted = [...results].sort((a, b) => {
    const pa = nameParts(a.f.name); const pb = nameParts(b.f.name);
    // Placeholder surnames (A … Z, AA …) sort like spreadsheet columns; real names sort alphabetically.
    const code = /^[A-Z]{1,3}$/;
    const cmp = (x: string, y: string) => (code.test(x) && code.test(y) && x.length !== y.length ? x.length - y.length : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }));
    switch (sort) {
      case 'last-desc': return cmp(pb.last, pa.last) || cmp(pb.first, pa.first);
      case 'first': return cmp(pa.first, pb.first) || cmp(pa.last, pb.last);
      case 'first-desc': return cmp(pb.first, pa.first) || cmp(pb.last, pa.last);
      case 'dept': return cmp(a.f.department, b.f.department) || cmp(pa.last, pb.last);
      default: return cmp(pa.last, pb.last) || cmp(pa.first, pb.first);
    }
  });
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const cur = Math.min(page, pages);
  const shown = sorted.slice((cur - 1) * PAGE, cur * PAGE);
  const filtered = sdgs.length + depts.length + schoolsSel.length + desigs.length + avail.length > 0 || inactive;
  const activeCount = sdgs.length + depts.length + schoolsSel.length + desigs.length + avail.length + (inactive ? 1 : 0);
  const sdgList = SDGS.map((g) => ({ ...g, count: sdgCount(g.n) })).sort((a, b) => b.count - a.count || a.n - b.n);
  const sdgShown = moreSdg ? sdgList : sdgList.filter((g, i) => i < 6 || sdgs.includes(g.n));

  const exportCsv = () => downloadCsv('faculty_search', ['Employee Code', 'Title', 'Name', 'Designation', 'Department', 'Email', 'ORCID', 'Areas of expertise', 'Research interests', 'SDGs', 'Approved publications'],
    sorted.map((e) => [e.f.id, e.f.title, e.f.name, e.f.designation, e.f.department, e.f.email, e.f.orcid, e.b?.expertise ?? '', e.b?.researchInterests ?? '',
      [...new Set([...(e.b?.sdgs ?? []), ...e.pubSdgs])].sort((x, y) => x - y).map((n) => `SDG ${n}`).join('; '), e.pubCount]));

  return (
    <div className="dir">
      <section className="dir-hero">
        <h1 className="dir-title"><PersonGlyph /> Find Profiles</h1>
        <form className="dir-search" role="search" onSubmit={(e) => { e.preventDefault(); update((p) => (draft.trim() ? p.set('q', draft.trim()) : p.delete('q'))); }}>
          <input type="search" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Search faculty profiles"
            placeholder={`Search in profiles at ${db.settings.institutionName}`} />
          <button type="submit" aria-label="Search"><svg viewBox="0 0 24 24" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg></button>
        </form>
        <p className="dir-hint">Search by name, department, research area, expertise, keyword or publication</p>
        {q && <p className="dir-q">Showing results for “{q}” · <button type="button" className="link-btn" onClick={() => { setDraft(''); update((p) => p.delete('q')); }}>clear search</button></p>}
      </section>

      <PortalCounts />

      <h2 className="dir-showing" id="dir-showing">{avail.length ? avail.map((k) => SHOWING[k]).join(' + ') : 'All profiles'}{avail.length > 0 && <button type="button" className="link-btn dir-showing-clear" onClick={() => update((p) => p.delete('avail'))}>Show all profiles</button>}</h2>
      <div className="dir-body">
        <aside className="dir-filters" aria-label="Filters">
          <div className="dir-filters-head">
            <h2>Filters{activeCount > 0 && <span className="facet-badge" aria-label={`${activeCount} selected`}>{activeCount}</span>}</h2>
            {filtered && <button type="button" className="link-btn" onClick={() => update((p) => { ['sdg', 'dept', 'school', 'desig', 'inactive', 'avail'].forEach((k) => p.delete(k)); })}>Clear all</button>}
          </div>

          {activeCount > 0 && (
            <ul className="facet-chips" aria-label="Selected filters">
              {avail.map((k) => <Chip key={`a${k}`} label={AVAIL[k].label} onRemove={() => toggle('avail', k)} />)}
              {sdgs.map((n) => <Chip key={`s${n}`} label={`SDG ${n}`} onRemove={() => toggleSdg(n)} />)}
              {schoolsSel.map((x) => <Chip key={`s${x}`} label={x} onRemove={() => toggle('school', x)} />)}
              {depts.map((d) => <Chip key={`d${d}`} label={d} onRemove={() => toggle('dept', d)} />)}
              {desigs.map((d) => <Chip key={`g${d}`} label={d} onRemove={() => toggle('desig', d)} />)}
              {inactive && <Chip label="Including former faculty" onRemove={() => update((p) => p.delete('inactive'))} />}
            </ul>
          )}

          <FacetGroup title="Find an expert for" selected={avail.length} defaultOpen>
            {Object.entries(AVAIL).map(([k, a]) => (
              <FacetOption key={k} checked={avail.includes(k)} onChange={() => toggle('avail', k)} count={availCount(k)} hint={a.hint}>{a.label}</FacetOption>
            ))}
          </FacetGroup>

          {hasSchools(db.settings) && (
            <FacetGroup title="School" selected={schoolsSel.length} defaultOpen>
              {db.settings.schools!.map((x) => (
                <FacetOption key={x.name} checked={schoolsSel.includes(x.name)} onChange={() => toggle('school', x.name)} count={schoolCount(x.name)}>{x.name}</FacetOption>
              ))}
            </FacetGroup>
          )}

          <FacetGroup title="Department" selected={depts.length} defaultOpen>
            {db.settings.departments.map((d) => (
              <FacetOption key={d} checked={depts.includes(d)} onChange={() => toggle('dept', d)} count={deptCount(d)}>{d}</FacetOption>
            ))}
          </FacetGroup>

          <FacetGroup title="Designation" selected={desigs.length} defaultOpen>
            {designations.map((d) => (
              <FacetOption key={d} checked={desigs.includes(d)} onChange={() => toggle('desig', d)} count={desigCount(d)}>{d || NO_DESIGNATION}</FacetOption>
            ))}
          </FacetGroup>

          <FacetGroup title="Sustainable Development Goals" selected={sdgs.length} defaultOpen={sdgs.length > 0}>
            {sdgShown.map((g) => (
              <FacetOption key={g.n} checked={sdgs.includes(g.n)} onChange={() => toggleSdg(g.n)} count={g.count} icon={<SdgIcon n={g.n} size={20} />}>
                <span className="facet-sdg-n">SDG {g.n}</span> {g.title}
              </FacetOption>
            ))}
            <button type="button" className="link-btn facet-more" onClick={() => setMoreSdg(!moreSdg)} aria-expanded={moreSdg}>{moreSdg ? 'Show fewer goals' : 'Show all 17 goals'}</button>
            {sdgs.length > 1 && <p className="hint">Showing faculty linked to any of the selected goals.</p>}
            <p className="hint">Linked through their profile, or through an accepted paper OpenAlex maps to the goal.</p>
          </FacetGroup>

          <TopicBrowser entries={entries} onPick={(t) => { setDraft(t); update((p) => { p.set('q', t); p.delete('avail'); }); toResults(); }} />
          <TopicBrowser papers entries={entries} onPick={(t) => { setDraft(t); update((p) => { p.set('q', t); p.delete('avail'); }); toResults(); }} />

          {isOffice && (
            <FacetGroup title="Former faculty" selected={inactive ? 1 : 0} defaultOpen>
              <FacetOption checked={inactive} onChange={() => update((p) => (inactive ? p.delete('inactive') : p.set('inactive', '1')))} count={db.faculty.filter((f) => !f.active).length} hint="Retired, resigned or transferred. Office of Research only">Include former faculty</FacetOption>
            </FacetGroup>
          )}
        </aside>

        <section className="dir-results" aria-label="Results">
          <div className="dir-bar">
            <span className="dir-count" aria-live="polite">{sorted.length ? `${(cur - 1) * PAGE + 1} – ${Math.min(cur * PAGE, sorted.length)} out of ${sorted.length} results` : 'No results'}</span>
            <label className="dir-sort">Sort by
              <select value={sort} onChange={(e) => update((p) => p.set('sort', e.target.value))}>{SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
            </label>
            <button type="button" className="link-btn" onClick={exportCsv} disabled={!sorted.length}>Export search results</button>
          </div>

          {shown.length ? (
            <ul className="person-grid">
              {shown.map((e) => <PersonCard key={e.f.id} e={e} tab={avail.some((k) => k === 'press' || k === 'media') ? 'engagement' : ''} />)}
            </ul>
          ) : (
            <div className="dir-empty">
              <p><b>No faculty match this search.</b></p>
              <p className="muted">Try fewer words, check the spelling, or clear the filters.</p>
            </div>
          )}

          {pages > 1 && (
            <nav className="pager" aria-label="Result pages">
              <button type="button" disabled={cur === 1} onClick={() => { update((p) => p.set('page', String(cur - 1)), true); toResults(); }}>‹ Previous</button>
              {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                <button type="button" key={n} className={n === cur ? 'on' : ''} aria-current={n === cur ? 'page' : undefined} onClick={() => { update((p) => p.set('page', String(n)), true); toResults(); }}>{n}</button>
              ))}
              <button type="button" disabled={cur === pages} onClick={() => { update((p) => p.set('page', String(cur + 1)), true); toResults(); }}>Next ›</button>
            </nav>
          )}
        </section>
      </div>
    </div>
  );
}

function PersonCard({ e, tab }: { e: Entry; tab: string }) {
  const href = `/faculty/${e.f.id}${tab ? `?tab=${tab}` : ''}`;
  const { db } = useStore();
  const activity = useMemo(() => activityByYear(db, e.f.id), [db, e.f.id]);
  const expertise = splitList(e.b?.expertise || e.b?.researchInterests).slice(0, 2);
  return (
    <li className="person-card">
      <Link to={href} tabIndex={-1} aria-hidden><Avatar name={e.f.name} photo={e.b?.photo} size={70} /></Link>
      <div className="person-info">
        <Link className="person-name" to={href}>{e.f.title} {e.f.name}</Link>
        {!e.f.active && <span className="badge Draft" style={{ alignSelf: 'flex-start' }} title={e.f.exitDate ? `Last working day ${e.f.exitDate.split('-').reverse().join('/')}` : undefined}>Former · {e.f.exitReason || 'left'}</span>}
        <a className="person-email" href={`mailto:${e.f.email}`}>{e.f.email}</a>
        <div className="person-role"><span className="person-dept">{e.f.department}</span>{e.f.designation?.trim() ? ` – ${e.f.designation}` : ''}</div>
        {expertise.length > 0 && <div className="person-expertise">{expertise.join(' · ')}</div>}
        {(e.b?.availableToSupervise || e.b?.availableForMedia) && (
          <div className="person-avail">{e.b?.availableToSupervise && <span className="avail sup">Supervises</span>}{e.b?.availableForMedia && <span className="avail media">Media</span>}</div>
        )}
        <ActivitySpark data={activity} height={22} />
      </div>
    </li>
  );
}

const PersonGlyph = () => <svg className="dir-glyph" viewBox="0 0 40 44" aria-hidden><circle cx="20" cy="15" r="8.5" /><path d="M4 44c0-9.5 7.2-16 16-16s16 6.5 16 16Z" /></svg>;

/**
 * What the institution holds, counted from approved records, as icons with numbers under the search (like a research
 * portal home). Each number is exactly what its link lists: approved records only, active faculty only.
 */
function PortalCounts() {
  const { db } = useStore();
  // Approved records of current faculty: former faculty stay in the database but are not counted.
  const ok = (kind: EntityKind) => forAnalysis(db, kind, (db[kind] as AnyRecord[]) ?? []).filter((r) => r.status === 'Approved').length;
  const active = new Set(db.faculty.filter((f) => f.active).map((f) => f.id));
  const people = (test: (b: Biodata) => boolean) => db.biodata.filter((b) => active.has(b.facultyId) && test(b)).length;
  const items: { label: string; n: number; to: string; d: string }[] = [
    { label: 'Profiles', n: active.size, to: '/faculty', d: 'M16 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12Zm-11 15c1-6.5 5.4-10 11-10s10 3.5 11 10Z' },
    { label: 'Research units', n: db.settings.departments.length, to: '/analytics/departments', d: 'M2 15 16 3l14 12h-4v14h-7v-8h-6v8H6V15Z' },
    { label: 'Outputs', n: ok('publications'), to: '/publications?status=Approved', d: 'M3 6c4.5-1.6 8.6-1.4 12 1.2V28c-3.4-2.6-7.5-2.8-12-1.2Zm26 0c-4.5-1.6-8.6-1.4-12 1.2V28c3.4-2.6 7.5-2.8 12-1.2Z' },
    { label: 'Grants', n: ok('grants'), to: '/grants?status=Approved', d: 'm16 2 13 6v15l-13 7-13-7V8Zm0 3.3L6.6 9.6 16 14l9.4-4.4ZM5 11.4v10.4l10 5.4V15.8Z' },
    { label: 'Intellectual property', n: ok('ipr'), to: '/ipr?status=Approved', d: 'M16 2a10 10 0 0 0-6 18c1.3 1 2 2.3 2 3.8V25h8v-1.2c0-1.5.7-2.8 2-3.8A10 10 0 0 0 16 2Zm-4 25h8v2h-8Zm1 3h6v1h-6Z' },
    { label: 'Prizes', n: ok('awards'), to: '/awards?status=Approved', d: 'M9 3h14v8a7 7 0 0 1-14 0Zm0 2H3a6 6 0 0 0 6 7Zm14 0h6a6 6 0 0 1-6 7Zm-9 13h4v5h-4Zm-4 6h12v5H10Z' },
    { label: 'Conferences', n: ok('conferences'), to: '/conferences?status=Approved', d: 'M11 4h10v4h8v20H3V8h8Zm2 2v2h6V6ZM3 15h26v2H3Z' },
    { label: 'Research supervisors', n: people((b) => b.availableToSupervise), to: '/faculty?avail=supervise', d: 'M16 4 2 11l14 7 11-5.5V20h2v-9Zm-8 12.2V22c2.3 1.9 5.1 3 8 3s5.7-1.1 8-3v-5.8L16 20Z' },
    { label: 'In the press', n: people((b) => (b.media?.length ?? 0) > 0), to: '/faculty?avail=press', d: 'M4 6h20v20H6a2 2 0 0 1-2-2Zm20 6h4v12a2 2 0 0 1-4 0ZM8 10v6h6v-6Zm9 0v2h4v-2Zm0 4v2h4v-2Zm-9 4v2h13v-2Zm0 4v2h13v-2Z' },
  ];
  return (
    <nav className="portal-counts" aria-label="What the institution holds">
      {items.map((x) => (
        <Link key={x.label} to={x.to} className="pc-item" onClick={() => { if (x.to.startsWith('/faculty')) scrollToResults(); }}>
          <span className="pc-ic"><svg viewBox="0 0 32 32" aria-hidden><path d={x.d} fillRule="evenodd" /></svg><b>{x.n.toLocaleString('en-IN')}</b></span>
          <span className="pc-label">{x.label}</span>
        </Link>
      ))}
    </nav>
  );
}

/** Every area of expertise and keyword in the directory, with how many faculty list it. */
/** Topics to browse: from profiles (expertise and keywords), or, with `papers`, OpenAlex's topics of accepted papers. */
function TopicBrowser({ entries, onPick, papers = false }: { entries: Entry[]; onPick: (t: string) => void; papers?: boolean }) {
  const [all, setAll] = useState(false);
  const topics = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const e of entries) {
      if (!e.f.active) continue;
      const mine = new Set((papers ? e.pubTopics : [...splitList(e.b?.expertise), ...splitList(e.b?.keywords), ...(e.b?.primaryInterest ? [e.b.primaryInterest] : [])]).map((t) => t.trim()).filter(Boolean));
      for (const t of mine) { const k = t.toLowerCase(); const cur = m.get(k); m.set(k, { label: cur?.label ?? t, n: (cur?.n ?? 0) + 1 }); }
    }
    return [...m.values()].sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  }, [entries, papers]);
  if (!topics.length) return null;
  const shown = all ? topics : topics.slice(0, 10);
  return (
    <FacetGroup title={papers ? 'Research topics from publications' : 'Browse by topic'} note={`${topics.length}`} className="dir-topics" id={papers ? 'dir-paper-topics' : 'dir-topics'}>
      <ul>{shown.map((t) => <li key={t.label}><button type="button" onClick={() => onPick(t.label)}>{t.label.charAt(0).toUpperCase() + t.label.slice(1)} <span>{t.n}</span></button></li>)}</ul>
      {topics.length > 10 && <button type="button" className="link-btn facet-more" onClick={() => setAll(!all)}>{all ? 'Show fewer topics' : `Show all ${topics.length} topics`}</button>}
    </FacetGroup>
  );
}

/**
 * One group of filters: a heading that opens and closes it, with how many of its options are selected. Native
 * <details>, so it works with the keyboard and screen readers without extra code.
 */
function FacetGroup({ title, selected = 0, note, defaultOpen = false, className = '', id, children }: { title: string; selected?: number; note?: string; defaultOpen?: boolean; className?: string; id?: string; children: ReactNode }) {
  return (
    <details className={`facet ${className}`} id={id} open={defaultOpen || selected > 0 || undefined}>
      <summary>
        <span className="facet-title">{title}</span>
        {selected > 0 ? <span className="facet-badge" aria-label={`${selected} selected`}>{selected}</span> : note ? <span className="facet-note">{note}</span> : null}
        <svg className="facet-chev" viewBox="0 0 16 16" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
      </summary>
      <div className="facet-body">{children}</div>
    </details>
  );
}

/** A checkbox option with its result count on the right and an optional one-line hint. */
function FacetOption({ checked, onChange, count, hint, icon, children }: { checked: boolean; onChange: () => void; count?: number; hint?: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <label className={`facet-opt ${count === 0 && !checked ? 'zero' : ''}`}>
      <input type="checkbox" checked={checked} onChange={onChange} />
      {icon}
      <span className="facet-label">{children}{hint && <span className="facet-hint">{hint}</span>}</span>
      {count != null && <span className="facet-n">{count}</span>}
    </label>
  );
}

const Chip = ({ label, onRemove }: { label: string; onRemove: () => void }) => (
  <li><button type="button" className="facet-chip" onClick={onRemove} aria-label={`Remove filter: ${label}`}>{label}<span aria-hidden>×</span></button></li>
);

/** Scrolls to the faculty list once the filtered results have rendered (below the sticky menu). */
function scrollToResults() {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = document.querySelector('#dir-showing');
    if (!el) return;
    const menu = document.querySelector('.nav') as HTMLElement | null;
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - (menu?.offsetHeight ?? 0) - 16, behavior: 'smooth' });
  }));
}
