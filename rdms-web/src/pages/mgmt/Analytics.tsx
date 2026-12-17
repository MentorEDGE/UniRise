import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BarCard, LineCard, RankList, useQuartileColors } from '../../components/charts';
import { Attainment, DataTable, Field, Input, PageTitle, Panel, Tabs } from '../../components/ui';
import type { Column } from '../../components/ui';
import {
  dateOf, facultyStats, fmtDate, inRange, lakh, pct, plural, trend, uniqueCounts,
} from '../../lib/analytics';
import { creditedFaculty } from '../../lib/domain';
import type { FacultyStats, TrendRow } from '../../lib/analytics';
import { joinPresent } from '../../lib/analytics';
import { useStore } from '../../lib/store';
import type { AnyRecord, EntityKind } from '../../lib/types';
import { ENTITY_LABEL, SDGS, listOf } from '../../lib/types';
import { useAnalyticsFilter } from './filters';
import { SCHOOL, hasSchools, inUnit, unitLabel } from '../../lib/org';

const nf = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 1 });

export function Tile({ label, value, sub, to }: { label: string; value: React.ReactNode; sub?: React.ReactNode; to?: string }) {
  const body = <><div className="tile-label">{label}</div><div className="tile-value">{value}</div>{sub && <div className="tile-sub">{sub}</div>}</>;
  return to ? <Link className="tile" to={to}>{body}</Link> : <div className="tile">{body}</div>;
}


// ---------------- Institution overview (now part of the Dashboard) ----------------

/**
 * The detailed charts that used to be the Institution Overview page, shown on the Dashboard below its headline
 * figures: journal quality, grant funding, FDP hours, conference participation, monthly activity, top journals and
 * funding agencies. Same filter and the same approved records of current faculty as the rest of the Dashboard.
 */
export function OverviewCharts({ filter, ay, rows }: { filter: { from: string; to: string; department: string }; ay: string; rows: TrendRow[] }) {
  const { db } = useStore();
  const u = useMemo(() => uniqueCounts(db, filter), [db, filter]);
  const journals = u.pubs.filter((p) => p.entryType === 'Journal Article');
  const quartileColors = useQuartileColors();
  // Monthly activity inside the selected academic year.
  const monthly = useMemo(() => {
    if (!filter.from || ay === 'all') return [];
    const out: Record<string, Record<string, number | string>> = {};
    const start = new Date(filter.from + 'T00:00:00Z');
    for (let i = 0; i < 12; i++) {
      const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
      const k = d.toISOString().slice(0, 7);
      out[k] = { m: d.toLocaleString('en', { month: 'short', timeZone: 'UTC' }), publications: 0, fdps: 0, conferences: 0, grants: 0 };
    }
    const add = (kind: EntityKind, xs: AnyRecord[]) => xs.forEach((r) => { const k = dateOf(kind, r).slice(0, 7); if (out[k]) out[k][kind] = (out[k][kind] as number) + 1; });
    add('publications', u.pubs); add('fdps', u.fdps); add('conferences', u.confs); add('grants', u.grants);
    return Object.values(out);
  }, [u, filter.from, ay]);
  return (
    <div className="cards dash-charts">
      <BarCard title="Journal quality (quartile)" sub="Journal articles per academic year" data={rows} xKey="ay" xLabel="Academic year" stacked
        series={(['q1', 'q2', 'q3', 'q4', 'unranked'] as const).map((k, i) => ({ key: k, label: k === 'unranked' ? 'Unranked' : k.toUpperCase(), color: quartileColors[i] }))} />
      <BarCard title="Grant funding (₹ lakh)" sub="Applied vs sanctioned, by year the proposal was applied" data={rows} xKey="ay" xLabel="Academic year" fmt={nf}
        series={[{ key: 'appliedL', label: 'Applied' }, { key: 'sanctionedL', label: 'Sanctioned' }, { key: 'receivedL', label: 'Received' }]} />
      <BarCard title="FDP hours" sub="Total hours of approved FDPs, workshops and courses" data={rows} xKey="ay" xLabel="Academic year" series={[{ key: 'fdpHours', label: 'FDP hours' }]} />
      <BarCard title="Conference participation" sub="By level" data={rows} xKey="ay" xLabel="Academic year" stacked series={[{ key: 'national', label: 'National' }, { key: 'international', label: 'International' }]} />
      {monthly.length > 0 && (
        <LineCard className="span-all" title="Monthly activity" sub={`Approved entries per month, AY ${ay}`} data={monthly} xKey="m" xLabel="Month"
          series={[{ key: 'publications', label: 'Publications' }, { key: 'fdps', label: 'FDPs' }, { key: 'conferences', label: 'Conferences' }, { key: 'grants', label: 'Grant proposals' }]} />
      )}
      <section className="card">
        <h3>Top journals</h3><p className="sub">Most-used venues in the selected period</p>
        <RankList rows={Object.entries(journals.reduce<Record<string, number>>((a, p) => ((a[p.venue] = (a[p.venue] ?? 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => ({ key: k, label: k, value: v }))} />
      </section>
      <section className="card">
        <h3>Top funding agencies</h3><p className="sub">Sanctioned amount</p>
        <RankList fmt={lakh} rows={Object.entries(u.sanctioned.reduce<Record<string, number>>((a, g) => ((a[g.agency] = (a[g.agency] ?? 0) + g.sanctionedAmount), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => ({ key: k, label: k, value: v }))} />
      </section>
    </div>
  );
}

// ---------------- Department comparison ----------------

interface DeptRow { dept: string; short: string; faculty: number; pubs: number; pubsPF: number; q12: number; proposals: number; sanctioned: number; fdpHoursPF: number; confPF: number; score: number; scorePF: number; pubAtt: number; fdpAtt: number; confAtt: number; biodata: number }

/** Short, unique labels for chart axes: initials for multi-word names (CSE), the first letters otherwise (Phys, Chem). */
export function shortNames(depts: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const used = new Set<string>();
  for (const d of depts) {
    const words = d.split(/[\s&,]+/).filter((w) => w.length > 2 && !['and', 'the', 'for'].includes(w.toLowerCase()));
    let base = words.length > 1 ? words.map((w) => w[0]).join('').toUpperCase() : (words[0] ?? d).slice(0, 4);
    let n = base.length === 1 ? 4 : base.length;
    while (used.has(base)) { n += 1; base = words.length > 1 ? `${base}${words[words.length - 1][n - words.length] ?? n}` : (words[0] ?? d).slice(0, n); }
    used.add(base); out[d] = base;
  }
  return out;
}

/**
 * One row per department, or per school with by = 'school' (a university). A school's counts take each record once,
 * however many of its departments share it; per-faculty figures divide by the school's active faculty.
 */
export function departmentRows(db: ReturnType<typeof useStore>['db'], filter: { from: string; to: string }, by: 'department' | 'school' = 'department'): DeptRow[] {
  const t = db.settings.targets;
  const units = by === 'school' ? (db.settings.schools ?? []).map((x) => x.name) : db.settings.departments;
  const short = by === 'school' ? Object.fromEntries(units.map((u) => [u, u.replace(/^(School|Faculty) of /i, '')])) : shortNames(db.settings.departments);
  return units.map((dept) => {
    const f = { ...filter, department: by === 'school' ? SCHOOL + dept : dept };
    const s = facultyStats(db, f);
    const u = uniqueCounts(db, f);
    const n = s.length || 1;
    const sum = (k: keyof FacultyStats) => s.reduce((a, x) => a + (x[k] as number), 0);
    return {
      dept, short: short[dept], faculty: s.length,
      pubs: u.pubs.length, pubsPF: u.pubs.length / n, q12: u.pubs.filter((p) => p.quartile === 'Q1' || p.quartile === 'Q2').length,
      proposals: u.grants.length, sanctioned: u.sanctionedAmount, fdpHoursPF: sum('fdpHours') / n, confPF: sum('conferences') / n,
      score: sum('score'), scorePF: sum('score') / n,
      pubAtt: pct(s.filter((x) => x.publications >= t.publicationsPerFaculty).length, s.length),
      fdpAtt: pct(s.filter((x) => x.fdpHours >= t.fdpHoursPerFaculty).length, s.length),
      confAtt: pct(s.filter((x) => x.conferences >= t.conferencesPerFaculty).length, s.length),
      biodata: Math.round(sum('biodata') / n),
    };
  });
}

export function DepartmentAnalytics() {
  const { db } = useStore();
  const { filter, bar } = useAnalyticsFilter({ allowDept: false });
  const [by, setBy] = useState<'department' | 'school'>(hasSchools(db.settings) ? 'school' : 'department');
  const unit = by === 'school' ? 'School' : 'Department';
  const rows = useMemo(() => departmentRows(db, filter, by), [db, filter, by]);
  const chart = rows.map((r) => ({ ...r, pubsPF: Math.round(r.pubsPF * 10) / 10, fdpHoursPF: Math.round(r.fdpHoursPF), confPF: Math.round(r.confPF * 10) / 10, scorePF: Math.round(r.scorePF * 10) / 10, sanctionedL: Math.round(r.sanctioned / 1e4) / 10 }));
  const cols: Column<DeptRow>[] = [
    { key: 'dept', label: unit, render: (r) => <Link to={`/analytics/faculty?dept=${encodeURIComponent(by === 'school' ? SCHOOL + r.dept : r.dept)}`}>{r.dept}</Link>, value: (r) => r.dept, className: 'unit-cell' },
    { key: 'faculty', label: 'Faculty', value: (r) => r.faculty, num: true },
    { key: 'pubs', label: 'Publications', value: (r) => r.pubs, num: true },
    { key: 'pubsPF', label: 'Per faculty', value: (r) => Math.round(r.pubsPF * 10) / 10, num: true },
    { key: 'q12', label: 'Q1+Q2', value: (r) => r.q12, num: true },
    { key: 'proposals', label: 'Grant proposals', value: (r) => r.proposals, num: true },
    { key: 'sanctioned', label: 'Sanctioned', value: (r) => r.sanctioned, render: (r) => lakh(r.sanctioned), num: true },
    { key: 'fdp', label: 'FDP h / faculty', value: (r) => Math.round(r.fdpHoursPF), num: true },
    { key: 'conf', label: 'Conf. / faculty', value: (r) => Math.round(r.confPF * 10) / 10, num: true },
    { key: 'score', label: 'Score / faculty', value: (r) => Math.round(r.scorePF * 10) / 10, num: true },
  ];
  return (
    <>
      <PageTitle sub={hasSchools(db.settings) ? 'Schools and departments side by side, per faculty member, from approved records.' : 'Departments side by side, per faculty member, from approved records.'}>Department Comparison</PageTitle>
      <Panel size="wide">{bar}</Panel>
      <Panel size="wide" title={`${unit} summary`}>
        {hasSchools(db.settings) && <Tabs value={by} onChange={setBy} tabs={[{ id: 'school', label: 'By school' }, { id: 'department', label: 'By department' }]} />}
        <DataTable rows={rows} columns={cols} rowKey={(r) => r.dept} exportName={by === 'school' ? 'school_comparison' : 'department_comparison'} pageSize={20} />
        <p className="note">Per-faculty figures divide by active faculty in the {unit.toLowerCase()}, so {by === 'school' ? 'schools' : 'departments'} of different sizes can be compared. Grant amounts credit the whole grant to every {unit.toLowerCase()} with an investigator on it{by === 'school' ? '; a record shared by departments of one school counts once for it' : ''}.</p>
      </Panel>
      <div className="cards">
        <BarCard title="Publications per faculty" data={chart} xKey="short" xLabel={unit} series={[{ key: 'pubsPF', label: 'Publications per faculty' }]} fmt={nf} />
        <BarCard title="Performance score per faculty" sub="Weighted score (see Settings → Targets & Scoring)" data={chart} xKey="short" xLabel={unit} series={[{ key: 'scorePF', label: 'Score per faculty' }]} fmt={nf} />
        <BarCard title="FDP hours per faculty" data={chart} xKey="short" xLabel={unit} series={[{ key: 'fdpHoursPF', label: 'FDP hours per faculty' }]} />
        <BarCard title="Sanctioned grant funding (₹ lakh)" data={chart} xKey="short" xLabel={unit} series={[{ key: 'sanctionedL', label: 'Sanctioned (₹ lakh)' }]} fmt={nf} />
        <section className="card span-all">
          <h3>Target attainment</h3>
          <p className="sub">Share of faculty in each department who met the per-faculty targets for the period ({db.settings.targets.publicationsPerFaculty} publications, {db.settings.targets.fdpHoursPerFaculty} FDP hours, {db.settings.targets.conferencesPerFaculty} conference)</p>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>{unit}</th><th>Publications target</th><th>FDP hours target</th><th>Conference target</th><th>Profile complete</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.dept}><td>{r.dept} <span className="muted">({r.short})</span></td><td><Attainment value={r.pubAtt} target={100} /></td><td><Attainment value={r.fdpAtt} target={100} /></td><td><Attainment value={r.confAtt} target={100} /></td><td><Attainment value={r.biodata} target={100} /></td></tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}

// ---------------- Faculty performance ----------------

export function facultyColumns(targets: { publicationsPerFaculty: number; fdpHoursPerFaculty: number }, departments: string[] = []): Column<FacultyStats>[] {
  const short = shortNames(departments);
  return [
    { key: 'rank', label: '#', value: (r) => r.score, render: () => null, className: 'rank-cell' },
    // Name on one line, with employee code and designation underneath: the table fits without wrapping names.
    { key: 'name', label: 'Faculty', value: (r) => `${r.faculty.title} ${r.faculty.name} (${joinPresent([r.faculty.id, r.faculty.designation])})`, className: 'person-cell',
      render: (r) => <><Link to={`/faculty/${r.faculty.id}`}>{r.faculty.title} {r.faculty.name}</Link><small>{joinPresent([r.faculty.id, r.faculty.designation], ' · ')}</small></> },
    { key: 'dept', label: 'Dept.', value: (r) => r.faculty.department, render: (r) => <span title={r.faculty.department}>{r.faculty.department.length <= 14 ? r.faculty.department : short[r.faculty.department] ?? r.faculty.department}</span>, className: 'nowrap' },
    { key: 'pubs', label: 'Pubs', value: (r) => r.publications, num: true, render: (r) => <span className={r.publications >= targets.publicationsPerFaculty ? 'meets' : undefined}>{r.publications}</span> },
    { key: 'q12', label: 'Q1+Q2', value: (r) => r.q1q2, num: true },
    { key: 'grants', label: 'Grants', value: (r) => r.grantsApplied, render: (r) => <span title={`${r.grantsApplied} applied, ${r.grantsSanctioned} sanctioned`}>{r.grantsApplied}{r.grantsSanctioned ? <small> ({r.grantsSanctioned})</small> : null}</span>, num: true },
    { key: 'amount', label: 'Funding', value: (r) => Math.round(r.sanctionedAmount), render: (r) => (r.sanctionedAmount ? lakh(r.sanctionedAmount) : '—'), num: true, className: 'nowrap' },
    { key: 'fdp', label: 'FDP h', value: (r) => r.fdpHours, num: true, render: (r) => <span className={r.fdpHours >= targets.fdpHoursPerFaculty ? 'meets' : undefined}>{r.fdpHours}</span> },
    { key: 'conf', label: 'Conf.', value: (r) => r.conferences, num: true },
    { key: 'awards', label: 'Awards', value: (r) => r.awards, num: true },
    { key: 'ipr', label: 'IP', value: (r) => r.ipr, num: true, render: (r) => <span title={r.patents ? `${plural(r.patents, 'patent')}` : undefined}>{r.ipr}</span> },
    { key: 'score', label: 'Score', value: (r) => r.score, num: true, render: (r) => <b>{nf(r.score)}</b> },
  ];
}

export function FacultyPerformance() {
  const { db } = useStore();
  const { filter, bar, years, ay } = useAnalyticsFilter();
  const [q, setQ] = useState('');
  const [view, setView] = useState<'dist' | 'desig' | 'dept' | 'top' | 'year' | 'sdg' | 'fields'>('dept');
  const all = useMemo(() => facultyStats(db, filter), [db, filter]);
  // The name / expertise search narrows both the graphs and the table.
  const stats = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return all;
    return all.filter((s) => `${s.faculty.name} ${s.faculty.id} ${s.faculty.designation} ${db.biodata.find((b) => b.facultyId === s.faculty.id)?.expertise ?? ''}`.toLowerCase().includes(t));
  }, [all, q, db]);
  const cols = facultyColumns(db.settings.targets, db.settings.departments);
  cols[0].render = (r) => stats.indexOf(r) + 1;
  const avg = (xs: FacultyStats[], k: 'score' | 'publications' | 'fdpHours' | 'conferences') => Math.round((xs.reduce((a, x) => a + x[k], 0) / (xs.length || 1)) * 10) / 10;
  const buckets = [0, 10, 20, 30, 40, 60].map((lo, i, a) => ({ range: i === a.length - 1 ? `${lo}+` : `${lo}–${a[i + 1] - 1}`, faculty: stats.filter((s) => s.score >= lo && (i === a.length - 1 || s.score < a[i + 1])).length }));
  const byDesig = listOf(db.settings, 'designations').filter((d) => stats.some((x) => x.faculty.designation === d)).map((d) => { const s = stats.filter((x) => x.faculty.designation === d); return { d: d.replace(' Professor', ' Prof.'), score: avg(s, 'score'), pubs: avg(s, 'publications') }; });
  const byDept = db.settings.departments.filter((d) => inUnit(db.settings, filter.department, d)).map((d) => { const s = stats.filter((x) => x.faculty.department === d); return { d: shortDept(d), score: avg(s, 'score'), pubs: avg(s, 'publications'), funding: Math.round(s.reduce((a, x) => a + x.sanctionedAmount, 0) / 100000 * 10) / 10 }; });
  const top = [...stats].sort((a, b) => b.score - a.score).slice(0, 10).map((s) => ({ name: s.faculty.name, score: s.score, pubs: s.publications }));
  const ids = new Set(stats.map((s) => s.faculty.id));
  const byYear = useMemo(() => trend(db, filter.department, [...years].sort().slice(-6)), [db, filter.department, years]);
  // Accepted papers of the faculty in the selection, in the period: for the OpenAlex SDG and field counts (2026-12-17).
  const selPubs = db.publications.filter((p) => p.status === 'Approved' && inRange(dateOf('publications', p), filter) && creditedFaculty('publications', p).some((id) => ids.has(id)));
  const sdg = SDGS.map((g) => {
    const fac = stats.filter((s) => db.biodata.find((b) => b.facultyId === s.faculty.id)?.sdgs?.includes(g.n));
    return { g: `SDG ${g.n}`, faculty: fac.length, pubs: fac.reduce((a, x) => a + x.publications, 0), mapped: selPubs.filter((p) => p.paperSdgs?.includes(g.n)).length };
  }).filter((r) => r.faculty || r.mapped);
  const fieldCount = new Map<string, number>();
  for (const p of selPubs) if (p.topic?.field) fieldCount.set(p.topic.field, (fieldCount.get(p.topic.field) ?? 0) + 1);
  const fields = [...fieldCount].map(([field, papers]) => ({ field, papers })).sort((a, z) => z.papers - a.papers || a.field.localeCompare(z.field)).slice(0, 12);
  const classified = selPubs.filter((p) => p.topic?.field).length;
  const tabs: [typeof view, string][] = [['dept', 'Department comparison'], ['top', 'Top faculty'], ['year', 'Output by year'], ['dist', 'Score distribution'], ['desig', 'By designation'], ['sdg', 'SDG contribution'], ['fields', 'Research fields']];
  return (
    <>
      <PageTitle sub="Each faculty member's approved activity and weighted score, with department comparisons.">Faculty Performance</PageTitle>
      <Panel size="wide" title="Search">
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'end' }}>
          {bar}
          <div style={{ flex: 1, minWidth: 280 }}><Field label="Faculty"><Input value={q} onChange={setQ} placeholder="Name, employee code, designation or expertise" type="search" /></Field></div>
        </div>
      </Panel>
      <section className="panel wide insights" aria-label="Faculty performance graphs">
        <div className="ins-stats">
          <div><span>Faculty</span><b>{stats.length}</b></div>
          <div><span>Average score</span><b>{avg(stats, 'score')}</b></div>
          <div><span>Average publications</span><b>{avg(stats, 'publications')}</b></div>
          <div><span>Sanctioned funding</span><b>{lakh(stats.reduce((a, x) => a + x.sanctionedAmount, 0))}</b></div>
        </div>
        <div className="ins-bar"><div className="net-seg" role="group" aria-label="Graph">{tabs.map(([id, l]) => <button key={id} type="button" className={view === id ? 'on' : ''} aria-pressed={view === id} onClick={() => setView(id)}>{l}</button>)}</div></div>
        <div className="ins-cards">
          {view === 'dept' && <BarCard title="Departments compared" sub={`Average per faculty${ay === 'all' ? '' : ` in AY ${ay}`}; funding in ₹ lakh`} data={byDept} xKey="d" xLabel="Department" series={[{ key: 'score', label: 'Avg score' }, { key: 'pubs', label: 'Avg publications' }, { key: 'funding', label: 'Funding (₹ L)' }]} fmt={nf} height={280} />}
          {view === 'top' && <BarCard title="Top 10 faculty by weighted score" data={top} xKey="name" xLabel="Faculty" series={[{ key: 'score', label: 'Score' }, { key: 'pubs', label: 'Publications' }]} height={280} />}
          {view === 'year' && <BarCard title="Research output by academic year" sub={unitLabel(filter.department) || 'All departments'} data={byYear} xKey="ay" xLabel="Academic year" stacked series={[{ key: 'journal', label: 'Journal' }, { key: 'confPaper', label: 'Conference paper' }, { key: 'bookChapter', label: 'Book / chapter' }, { key: 'proposals', label: 'Grant proposals' }]} height={280} />}
          {view === 'dist' && <BarCard title="Score distribution" sub="Number of faculty in each score band" data={buckets} xKey="range" xLabel="Score band" series={[{ key: 'faculty', label: 'Faculty' }]} height={280} />}
          {view === 'desig' && <BarCard title="Average by designation" data={byDesig} xKey="d" xLabel="Designation" series={[{ key: 'score', label: 'Avg score' }, { key: 'pubs', label: 'Avg publications' }]} fmt={nf} height={280} />}
          {view === 'sdg' && (sdg.length ? <BarCard title="SDG-wise research contribution" sub="Faculty listing each goal on their approved profile and their publications in the period; and accepted papers in the period that OpenAlex maps to the goal from their content" data={sdg} xKey="g" xLabel="Goal" series={[{ key: 'faculty', label: 'Faculty (profile)' }, { key: 'pubs', label: 'Their publications' }, { key: 'mapped', label: 'Papers mapped by OpenAlex' }]} height={280} /> : <p className="muted ins-empty">No faculty in this selection list an SDG on their approved profile, and OpenAlex maps none of their papers in the period to a goal.</p>)}
          {view === 'fields' && (fields.length ? <BarCard title="Research fields" sub={`Accepted papers in the period by OpenAlex field, from each paper’s main topic: ${classified} of ${selPubs.length} paper${selPubs.length === 1 ? '' : 's'} classified${fieldCount.size > 12 ? '; the 12 largest fields shown' : ''}`} data={fields} xKey="field" xLabel="Field" horizontal series={[{ key: 'papers', label: 'Papers' }]} height={Math.max(200, fields.length * 34 + 40)} /> : <p className="muted ins-empty">None of the accepted papers in this selection has been classified by OpenAlex yet. Papers need a DOI; the count runs daily.</p>)}
        </div>
        <p className="ins-note">{ids.size} faculty in the selection. Graphs and table follow the academic year, department and faculty search above.</p>
      </section>
      <Panel size="wide" title="Faculty ranking by weighted score">
        <DataTable rows={stats} columns={cols} rowKey={(r) => r.faculty.id} exportName="faculty_performance" pageSize={20} />
        <p className="note">Green values meet the per-faculty target. Grants show proposals, with sanctioned ones in brackets; funding is each person's investigator share. Co-authored work credits every internal author. Click a name for the full profile.</p>
      </Panel>
    </>
  );
}

const shortDept = (d: string) => (d.length > 18 ? d.split(/[\s&]+/).filter(Boolean).map((w) => w[0]).join('') : d);

// ---------------- Participation & compliance ----------------

export function ParticipationAnalytics() {
  const { db } = useStore();
  const { filter, bar } = useAnalyticsFilter();
  const stats = useMemo(() => facultyStats(db, filter), [db, filter]);
  const t = db.settings.targets;
  const n = stats.length;
  const share = (fn: (s: FacultyStats) => boolean) => ({ count: stats.filter(fn).length, pct: pct(stats.filter(fn).length, n) });
  const measures = [
    { label: 'Published at least once', ...share((s) => s.publications > 0) },
    { label: `Met publication target (${t.publicationsPerFaculty})`, ...share((s) => s.publications >= t.publicationsPerFaculty) },
    { label: 'Attended / organised an FDP', ...share((s) => s.fdps > 0) },
    { label: `Met FDP-hours target (${t.fdpHoursPerFaculty} h)`, ...share((s) => s.fdpHours >= t.fdpHoursPerFaculty) },
    { label: 'Participated in a conference', ...share((s) => s.conferences > 0) },
    { label: 'Received an honour or award', ...share((s) => s.awards > 0) },
    { label: 'Applied for an external grant', ...share((s) => s.grantsApplied > 0) },
    { label: 'Holds a sanctioned grant', ...share((s) => s.grantsSanctioned > 0) },
    { label: 'Profile ≥ 80% complete', ...share((s) => s.biodata >= 80) },
  ];
  const noFdp = stats.filter((s) => s.fdpHours < t.fdpHoursPerFaculty);
  const lowBio = stats.filter((s) => s.biodata < 80).sort((a, b) => a.biodata - b.biodata);

  const missingDocs = [
    ...db.publications.filter((p) => p.status === 'Approved' && p.entryType !== 'Book' && !p.pdfName).map((r) => ({ k: 'publications' as EntityKind, r: r as AnyRecord })),
    ...db.fdps.filter((p) => p.status === 'Approved' && !p.certificateName).map((r) => ({ k: 'fdps' as EntityKind, r: r as AnyRecord })),
  ].filter(({ k, r }) => { const d = dateOf(k, r); return (!filter.from || d >= filter.from) && (!filter.to || d <= filter.to); });

  const simple: Column<FacultyStats>[] = [
    { key: 'name', label: 'Faculty', value: (r) => r.faculty.name, render: (r) => <Link to={`/faculty/${r.faculty.id}`}>{r.faculty.title} {r.faculty.name}</Link> },
    { key: 'dept', label: 'Department', value: (r) => r.faculty.department },
  ];
  const byId = new Map(db.faculty.map((f) => [f.id, f]));
  const recCols: Column<{ k: EntityKind; r: AnyRecord }>[] = [
    { key: 'type', label: 'Type', value: (x) => ENTITY_LABEL[x.k] },
    { key: 'id', label: 'ID', value: (x) => x.r.id },
    { key: 'who', label: 'Faculty', value: (x) => byId.get(x.r.facultyId)?.name ?? '' },
    { key: 'dept', label: 'Department', value: (x) => byId.get(x.r.facultyId)?.department ?? '' },
    { key: 'at', label: 'Last update', value: (x) => x.r.updatedAt, render: (x) => fmtDate(x.r.updatedAt) },
  ];

  return (
    <>
      <PageTitle sub="How many faculty meet each annual target, and whose profiles are incomplete.">Participation & Compliance</PageTitle>
      <Panel size="wide">{bar}</Panel>
      <div className="cards">
        <section className="card span-all">
          <h3>Participation rates</h3><p className="sub">Share of {n} active faculty</p>
          <table className="tbl"><tbody>{measures.map((m) => <tr key={m.label}><td style={{ width: '40%' }}>{m.label}</td><td><Attainment value={m.pct} target={100} /></td><td className="num" style={{ width: 90, whiteSpace: 'nowrap' }}>{m.count} / {n}</td></tr>)}</tbody></table>
        </section>
        <section className="card">
          <h3>Below FDP-hours target ({noFdp.length})</h3><p className="sub">Target {t.fdpHoursPerFaculty} hours in the period</p>
          <DataTable rows={noFdp} columns={[...simple, { key: 'h', label: 'Hours', value: (r) => r.fdpHours, num: true }, { key: 'gap', label: 'Short by', value: (r) => t.fdpHoursPerFaculty - r.fdpHours, num: true }]} rowKey={(r) => r.faculty.id} pageSize={8} exportName="fdp_shortfall" empty="All faculty met the FDP target." />
        </section>
        <section className="card">
          <h3>Incomplete profiles ({lowBio.length})</h3><p className="sub">Below 80% — needed for accreditation files</p>
          <DataTable rows={lowBio} columns={[...simple, { key: 'b', label: 'Complete', value: (r) => r.biodata, render: (r) => <Attainment value={r.biodata} target={100} />, num: true }]} rowKey={(r) => r.faculty.id} pageSize={8} exportName="incomplete_profiles" empty="All profiles are at least 80% complete." />
        </section>
        <section className="card span-all">
          <h3>Approved entries without supporting documents ({missingDocs.length})</h3><p className="sub">Publications without full text and FDPs without certificate in the period</p>
          <DataTable rows={missingDocs} columns={recCols.slice(0, 4)} rowKey={(x) => x.r.id} pageSize={8} exportName="missing_documents" empty="All approved entries have documents." />
        </section>
      </div>
    </>
  );
}

