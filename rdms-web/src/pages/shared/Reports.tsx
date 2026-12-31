import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Alert, DataTable, Field, Input, PageTitle, Panel, Select, useToast } from '../../components/ui';
import type { Column } from '../../components/ui';
import { downloadCsv } from '../../lib/csv';
import { academicYearRange, dateOf, facultyStats, fmtDate, forAnalysis, inr, lakh, uniqueCounts } from '../../lib/analytics';
import { REPORT_GROUP_TITLE, REPORTS, runReport } from '../../lib/reports';
import type { ReportDef } from '../../lib/reports';
import { creditedFaculty, downloadPdf, useStore } from '../../lib/store';
import type { AnyRecord, EntityKind } from '../../lib/types';
import { STATUS_LABEL, STATUSES, ipTypeLabel, reportOn } from '../../lib/types';
import { useAnalyticsFilter } from '../mgmt/filters';
import { listColumns } from '../../lib/entities';
import { RecordDetail } from './RecordDetail';
import { focusMatcher, RecordInsights } from '../../components/insights';
import type { Focus } from '../../components/insights';
import { departmentsIn, hasSchools, inUnit, schoolOf, unitFieldLabel, unitLabel, unitOptions } from '../../lib/org';

const GROUP_TITLE = REPORT_GROUP_TITLE;

const NOUN: Partial<Record<EntityKind, string>> = { publications: 'publication', grants: 'grant proposal', fdps: 'programme', conferences: 'conference', awards: 'honour or award', ipr: 'IP record', seedMoney: 'application' };
/** One line under each report's name saying what it shows. */
function describe(d: ReportDef) {
  if (d.mode === 'group') return `By ${(d.groupLabel ?? '').toLowerCase()}: ${(d.measures ?? []).slice(0, 3).map((m) => (m.label === 'Count' ? 'count' : m.label)).join(', ')}`;
  return `One row per ${NOUN[d.kind] ?? 'record'}${d.where ? ', matching records only' : ''}`;
}

export function ReportsPage() {
  const { group = 'publications' } = useParams();
  const { db, user } = useStore();
  const [params, setParams] = useSearchParams();
  // Reports the Office has switched off are not listed (2026-12-01).
  const defs = REPORTS.filter((r) => r.group === group && (!r.needsSchools || hasSchools(db.settings)) && reportOn(db.settings, r.id));
  // The first report opens straight away; choosing another keeps it in the URL.
  const def = defs.find((d) => d.id === params.get('r')) ?? defs.find((d) => d.mode === 'group') ?? defs[0];
  const isFaculty = user?.role === 'faculty';
  const [form, setForm] = useState({ from: '', to: '', dept: '', emp: '', status: 'Approved' });
  const [applied, setApplied] = useState(form);
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const result = useMemo(() => {
    if (!def) return null;
    const byId = new Map(db.faculty.map((f) => [f.id, f]));
    const q = applied;
    const recs = (db[def.kind] as AnyRecord[]).filter((r) => {
      const ids = creditedFaculty(def.kind, r);
      if (isFaculty && !ids.includes(user!.facultyId!)) return false;
      if (q.status && r.status !== q.status) return false;
      const d = dateOf(def.kind, r);
      if (q.from && d < q.from) return false;
      if (q.to && d > q.to) return false;
      if (q.dept && !ids.some((id) => inUnit(db.settings, q.dept, byId.get(id)?.department ?? ''))) return false;
      if (q.emp && !ids.some((id) => id.toLowerCase() === q.emp.trim().toLowerCase())) return false;
      return true;
    });
    return runReport(def, forAnalysis(db, def.kind, recs), { db, byId }); // former faculty: in the database, not in reports
  }, [def, db, applied, isFaculty, user]);

  if (!GROUP_TITLE[group]) return <Panel><Alert kind="error">Unknown report group.</Alert></Panel>;
  if (!defs.length) return <><PageTitle>{GROUP_TITLE[group]}</PageTitle><Panel><Alert kind="info">Your institution has switched off these reports. The Office of Research can turn them on under Institution → Reports.</Alert></Panel></>;
  const fmtCell = (v: string | number, i: number) => (result!.money[i] && typeof v === 'number' ? inr(v) : typeof v === 'number' ? v.toLocaleString('en-IN') : v);
  /** The same table as a PDF, with what was chosen in the filters under the title. */
  const pdf = async () => {
    if (!def || !result) return;
    const q = applied;
    const parts = [isFaculty ? 'My entries' : q.status ? `${STATUS_LABEL[q.status as keyof typeof STATUS_LABEL] ?? q.status} entries` : 'All statuses',
      q.from || q.to ? `${q.from ? fmtDate(q.from) : 'the start'} to ${q.to ? fmtDate(q.to) : 'today'}` : 'all dates', q.dept ? unitLabel(q.dept) : '', q.emp ? `employee ${q.emp.trim()}` : ''].filter(Boolean);
    setBusy(true);
    try {
      await downloadPdf(`${GROUP_TITLE[group]}: ${def.title}`, parts.join(' · '), [{ header: result.header, rows: result.rows.map((r) => r.map((v, i) => fmtCell(v, i))), total: result.total?.map((v, i) => fmtCell(v, i)), numeric: result.numeric }],
        def.mode === 'group' ? ['A record with several internal authors appears under each of them; the total counts it once.'] : []);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const cols: Column<(string | number)[]>[] = result ? result.header.map((h, i) => ({ key: String(i), label: h, num: result.numeric[i], value: (r) => r[i], render: (r) => fmtCell(r[i], i) })) : [];
  return (
    <>
      <PageTitle sub="Ready-made tables from approved records. Choose a report, narrow it down, and export it.">{GROUP_TITLE[group]}</PageTitle>
      <div className="rep-layout">
        <nav className="rep-nav" aria-label="Reports">
          {([['group', 'Summaries', 'Counts and totals'], ['list', 'Record lists', 'One row per record']] as const).map(([mode, title, hint]) => (
            <section key={mode}>
              <h2>{title}<span>{hint}</span></h2>
              <ul>
                {defs.filter((d) => d.mode === mode).map((d) => (
                  <li key={d.id}>
                    <button type="button" className={d.id === def?.id ? 'on' : ''} aria-current={d.id === def?.id ? 'page' : undefined} onClick={() => setParams({ r: d.id }, { replace: true })}>
                      {d.title}<small>{describe(d)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
        <div className="rep-main">
      {def && result && (
        <Panel size="wide" title={<>{def.title}{isFaculty && <span className="muted" style={{ fontWeight: 400 }}> · my entries</span>}</>}>
          <form className="grid" onSubmit={(e) => { e.preventDefault(); setApplied(form); }}>
            <Field label="From Date"><input type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></Field>
            <Field label="To Date"><input type="date" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
            {user?.role === 'office' && <Field label="Status"><Select value={form.status} onChange={(v) => setForm({ ...form, status: v })} options={STATUSES.map((x) => ({ value: x, label: STATUS_LABEL[x] }))} placeholder="ALL" /></Field>}
            {!isFaculty ? <Field label={unitFieldLabel(db.settings)}><Select value={form.dept} onChange={(v) => setForm({ ...form, dept: v })} options={unitOptions(db.settings)} placeholder="ALL" /></Field> : <span />}
            {!isFaculty && <Field label="Employee Code"><Input value={form.emp} onChange={(v) => setForm({ ...form, emp: v })} list="emp-codes" /></Field>}
            <datalist id="emp-codes">{db.faculty.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</datalist>
            <div className="span4 btn-row search-actions">
              <button className="btn" type="submit">View</button>
              <button className="btn secondary" type="button" onClick={() => downloadCsv(def.title, result.header, result.total ? [...result.rows, result.total] : result.rows)} disabled={!result.rows.length}>Export CSV</button>
              <button className="btn secondary" type="button" onClick={() => void pdf()} disabled={!result.rows.length || busy}>{busy ? 'Making PDF…' : 'Download PDF'}</button>
              <button className="btn secondary" type="button" onClick={() => window.print()}>Print</button>
            </div>
          </form>
          <p className="note">Dates use the publication month, the grant applied date, the programme / conference start date, or the date an honour was received. {def.mode === 'group' && 'A record with several internal authors appears under each of them; the total counts it once.'}</p>
          <DataTable rows={result.rows} columns={cols} rowKey={(r) => r.join('|')} pageSize={25}
            footer={result.total ? <tr>{result.total.map((v, i) => <td key={i} className={result.numeric[i] ? 'num' : ''}>{fmtCell(v, i)}</td>)}</tr> : undefined} />
        </Panel>
      )}
        </div>
      </div>
    </>
  );
}

// ---------------- Seed money report (management) ----------------

export function SeedMoneyReport() {
  const { db } = useStore();
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ from: `${new Date().getFullYear()}-01-01`, to: today, status: '' });
  const [applied, setApplied] = useState(form);
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = db.seedMoney.filter((s) => (!applied.from || s.appliedDate >= applied.from) && (!applied.to || s.appliedDate <= applied.to) && (!applied.status || s.status === applied.status))
    .sort((a, b) => b.appliedDate.localeCompare(a.appliedDate));
  const counted = forAnalysis(db, 'seedMoney', rows).filter((s) => s.status === 'Approved'); // figures count approved projects of current faculty; the table lists every project
  const total = counted.reduce((a, s) => a + s.sanctionedAmount, 0);
  const [focus, setFocus] = useState<Focus | null>(null);
  const match = useMemo(() => focusMatcher('seedMoney', db), [db]);
  const tableRows = focus ? rows.filter((r) => match(r, focus)) : rows;
  return (
    <>
      <PageTitle sub="Seed money applications and the amounts sanctioned.">Seed Money Projects</PageTitle>
      <Panel size="wide">
        <form className="grid" onSubmit={(e) => { e.preventDefault(); setApplied(form); setFocus(null); }}>
          <Field label="From Date"><input type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></Field>
          <Field label="To Date"><input type="date" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
          <Field label="Status"><Select value={form.status} onChange={(v) => setForm({ ...form, status: v })} options={STATUSES.map((x) => ({ value: x, label: STATUS_LABEL[x] }))} placeholder="ALL" /></Field>
          <div className="btn-row" style={{ alignSelf: 'end', marginTop: 0 }}><button className="btn" type="submit">View</button></div>
        </form>
        <p className="note">Seed money window is <b>{db.settings.seedMoneyWindowOpen ? 'open' : 'closed'}</b>. The Office of Research changes it under Institution → Institution &amp; Departments.</p>
      </Panel>
      <RecordInsights kind="seedMoney" rows={counted} listed={rows.length} db={db} focus={focus} onFocus={setFocus} />
      <Panel size="wide">
        <DataTable rows={tableRows} columns={listColumns(db, 'seedMoney', { showOwner: true })} rowKey={(r) => r.id} onRowClick={(r) => setOpenId(r.id)} exportName="seed_money" />
        <p className="note">Total sanctioned in the selection: <b>{inr(total)}</b>.</p>
      </Panel>
      {openId && <RecordDetail kind="seedMoney" id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

// ---------------- Annual activity report (management) ----------------

export function AnnualReport() {
  const { db } = useStore();
  const { filter, bar, ay } = useAnalyticsFilter();
  const range = ay === 'all' ? { from: '', to: '' } : academicYearRange(ay, db.settings.academicYearStartMonth);
  const depts = departmentsIn(db.settings, filter.department) ?? db.settings.departments;
  const byId = new Map(db.faculty.map((f) => [f.id, f]));
  const all = uniqueCounts(db, filter);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  /** The report as a PDF: the summary table, each list as a numbered table, and the faculty-wise summary (2026-12-01). */
  const pdf = async () => {
    const schools = hasSchools(db.settings);
    const counts = (u: ReturnType<typeof uniqueCounts>, facultyCount: number) => [facultyCount, u.pubs.length, u.pubs.filter((p) => p.quartile === 'Q1' || p.quartile === 'Q2').length, u.grants.length, lakh(u.sanctionedAmount), lakh(u.seedAmount), `${u.fdps.length} (${u.fdpHours})`, u.confs.length, u.awards.length];
    const list = (heading: string, items: string[]) => ({ heading, header: ['#', 'Item'], rows: items.map((x, i) => [i + 1, x]), numeric: [true, false] });
    const stats = facultyStats(db, filter).sort((a, b) => a.faculty.department.localeCompare(b.faculty.department) || a.faculty.name.localeCompare(b.faculty.name));
    setBusy(true);
    try {
      await downloadPdf(`Annual Activity Report${ay === 'all' ? '' : ` ${ay}`}`, `${ay === 'all' ? 'All years' : `Academic Year ${ay}`}${filter.department ? ` · ${unitLabel(filter.department)}` : ''}${range.from ? ` · ${fmtDate(range.from)} to ${fmtDate(range.to)}` : ''} · approved entries only`, [
        { heading: 'Summary', header: ['Department', ...(schools ? ['School'] : []), 'Faculty', 'Publications', 'Q1+Q2', 'Grant proposals', 'Sanctioned', 'Seed money', 'FDPs (hours)', 'Conferences', 'Honours'],
          rows: depts.map((d) => [d, ...(schools ? [schoolOf(db.settings, d)] : []), ...counts(uniqueCounts(db, { ...filter, department: d }), db.faculty.filter((f) => f.active && f.department === d).length)]),
          total: depts.length > 1 ? [`${filter.department ? unitLabel(filter.department) : 'Institution'} (unique)`, ...(schools ? [''] : []), ...counts(all, db.faculty.filter((f) => f.active && inUnit(db.settings, filter.department, f.department)).length)] : undefined,
          numeric: [false, ...(schools ? [false] : []), true, true, true, true, true, true, true, true, true] },
        list(`Sanctioned research grants (${all.sanctioned.length})`, all.sanctioned.map((g) => `“${g.title}” — ${g.agency}; PI ${g.investigators.find((i) => i.role === 'PI')?.name ?? ''}; ${inr(g.sanctionedAmount)} sanctioned (${g.outcome})`)),
        list('Journal publications in Q1 / Q2 journals', all.pubs.filter((p) => p.quartile === 'Q1' || p.quartile === 'Q2').map((p) => `${p.authors.map((a) => a.name).join(', ')}. “${p.title}”, ${p.venue} (${p.quartile}), ${p.month} ${p.year}.`)),
        list('Programmes organised and invited talks', [...all.fdps.filter((f) => f.role !== 'Attended').map((f) => `${f.role}: ${f.programmeType} “${f.title}” — ${byId.get(f.facultyId)?.name}, ${fmtDate(f.fromDate)}`),
          ...all.confs.filter((c) => c.participation === 'Invited Talk / Keynote' || c.participation === 'Organised').map((c) => `${c.participation}: ${c.conferenceName} — ${byId.get(c.facultyId)?.name}, ${c.venue}, ${fmtDate(c.fromDate)}`)]),
        list('Honours & Awards', [...all.awards.map((a) => `${a.title} — ${byId.get(a.facultyId)?.name}; conferred by ${a.awardedBy} (${a.level}), ${fmtDate(a.awardDate)}`), ...all.confs.filter((c) => c.award).map((c) => `${c.award} — ${byId.get(c.facultyId)?.name}, ${c.conferenceName}`)]),
        list(`Intellectual Property (${all.ipr.length})`, [...all.ipr].sort((a, z) => a.filingDate.localeCompare(z.filingDate)).map((x) => `${ipTypeLabel(x)} (${x.stage}): “${x.title}” — ${byId.get(x.facultyId)?.name}; ${x.office}, application / registration no. ${x.applicationNumber}, filed ${fmtDate(x.filingDate)}`)),
        { heading: 'Faculty-wise summary', header: ['Faculty', 'Department', 'Pubs', 'Grants', 'FDP h', 'Conf.', 'Awards', 'Score'],
          rows: stats.map((x) => [`${x.faculty.title} ${x.faculty.name}`, x.faculty.department, x.publications, `${x.grantsApplied}${x.grantsSanctioned ? ` (${x.grantsSanctioned})` : ''}`, x.fdpHours, x.conferences, x.awards, x.score]),
          numeric: [false, false, true, true, true, true, true, true] },
      ]);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <PageTitle sub="A printable summary of the academic year, by department, from approved records.">Annual Activity Report</PageTitle>
      <div className="panel wide no-print" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
        {bar}
        <div className="btn-row" style={{ marginTop: 0 }}>
          <button className="btn" disabled={busy} onClick={() => void pdf()}>{busy ? 'Making PDF…' : 'Download PDF'}</button>
          <button className="btn secondary" onClick={() => window.print()}>Print</button>
        </div>
      </div>
      <article className="cv report">
        <h1>{db.settings.institutionName}</h1>
        <div>Annual Research &amp; Faculty Development Report — {ay === 'all' ? 'All years' : `Academic Year ${ay}`}{filter.department && ` — ${unitLabel(filter.department)}`}</div>
        <div className="muted">{range.from && `${fmtDate(range.from)} to ${fmtDate(range.to)} · `}Approved entries only · generated {fmtDate(new Date().toISOString())}</div>
        <h2>Summary</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Department</th>{hasSchools(db.settings) && <th>School</th>}<th className="num">Faculty</th><th className="num">Publications</th><th className="num">Q1+Q2</th><th className="num">Grant proposals</th><th className="num">Sanctioned</th><th className="num">Seed money</th><th className="num">FDPs (hours)</th><th className="num">Conferences</th><th className="num">Honours</th></tr></thead>
            <tbody>
              {depts.map((d) => {
                const u = uniqueCounts(db, { ...filter, department: d });
                return <tr key={d}><td>{d}</td>{hasSchools(db.settings) && <td>{schoolOf(db.settings, d)}</td>}<td className="num">{db.faculty.filter((f) => f.active && f.department === d).length}</td><td className="num">{u.pubs.length}</td>
                  <td className="num">{u.pubs.filter((p) => p.quartile === 'Q1' || p.quartile === 'Q2').length}</td><td className="num">{u.grants.length}</td><td className="num">{lakh(u.sanctionedAmount)}</td>
                  <td className="num">{lakh(u.seedAmount)}</td><td className="num">{u.fdps.length} ({u.fdpHours})</td><td className="num">{u.confs.length}</td><td className="num">{u.awards.length}</td></tr>;
              })}
            </tbody>
            {depts.length > 1 && <tfoot><tr><td>{filter.department ? unitLabel(filter.department) : 'Institution'} (unique)</td>{hasSchools(db.settings) && <td />}<td className="num">{db.faculty.filter((f) => f.active && inUnit(db.settings, filter.department, f.department)).length}</td><td className="num">{all.pubs.length}</td><td className="num">{all.pubs.filter((p) => p.quartile === 'Q1' || p.quartile === 'Q2').length}</td><td className="num">{all.grants.length}</td><td className="num">{lakh(all.sanctionedAmount)}</td><td className="num">{lakh(all.seedAmount)}</td><td className="num">{all.fdps.length} ({all.fdpHours})</td><td className="num">{all.confs.length}</td><td className="num">{all.awards.length}</td></tr></tfoot>}
          </table>
        </div>
        <h2>Sanctioned research grants ({all.sanctioned.length})</h2>
        {all.sanctioned.length ? <ol>{all.sanctioned.map((g) => <li key={g.id}>“{g.title}” — {g.agency}; PI {g.investigators.find((i) => i.role === 'PI')?.name}; {inr(g.sanctionedAmount)} sanctioned ({g.outcome})</li>)}</ol> : <p className="muted">None.</p>}
        <h2>Journal publications in Q1 / Q2 journals</h2>
        {(() => {
          const top = all.pubs.filter((p) => p.quartile === 'Q1' || p.quartile === 'Q2');
          return top.length ? <ol>{top.map((p) => <li key={p.id}>{p.authors.map((a) => a.name).join(', ')}. “{p.title}”, <i>{p.venue}</i> ({p.quartile}), {p.month} {p.year}.</li>)}</ol> : <p className="muted">None.</p>;
        })()}
        <h2>Programmes organised and invited talks</h2>
        {(() => {
          const org = [...all.fdps.filter((f) => f.role !== 'Attended').map((f) => `${f.role}: ${f.programmeType} “${f.title}” — ${byId.get(f.facultyId)?.name}, ${fmtDate(f.fromDate)}`),
            ...all.confs.filter((c) => c.participation === 'Invited Talk / Keynote' || c.participation === 'Organised').map((c) => `${c.participation}: ${c.conferenceName} — ${byId.get(c.facultyId)?.name}, ${c.venue}, ${fmtDate(c.fromDate)}`)];
          return org.length ? <ol>{org.map((x, i) => <li key={i}>{x}</li>)}</ol> : <p className="muted">None.</p>;
        })()}
        <h2>Honours &amp; Awards ({all.awards.length + all.confs.filter((c) => c.award).length})</h2>
        {(() => {
          const aw = [...all.awards.map((a) => ({ id: a.id, text: `${a.title} — ${byId.get(a.facultyId)?.name}; conferred by ${a.awardedBy} (${a.level}), ${fmtDate(a.awardDate)}` })),
            ...all.confs.filter((c) => c.award).map((c) => ({ id: c.id, text: `${c.award} — ${byId.get(c.facultyId)?.name}, ${c.conferenceName}` }))];
          return aw.length ? <ol>{aw.map((x) => <li key={x.id}>{x.text}</li>)}</ol> : <p className="muted">None recorded.</p>;
        })()}
        <h2>Intellectual Property ({all.ipr.length})</h2>
        {all.ipr.length ? <ol>{[...all.ipr].sort((a, z) => a.filingDate.localeCompare(z.filingDate)).map((x) => <li key={x.id}>{ipTypeLabel(x)} ({x.stage}): “{x.title}” — {byId.get(x.facultyId)?.name}; {x.office}, application / registration no. {x.applicationNumber}, filed {fmtDate(x.filingDate)}</li>)}</ol> : <p className="muted">None recorded.</p>}
        <h2>Faculty-wise summary</h2>
        <FacultySummaryTable filter={filter} />
      </article>
    </>
  );
}

function FacultySummaryTable({ filter }: { filter: { from: string; to: string; department: string } }) {
  const { db } = useStore();
  const stats = facultyStats(db, filter).sort((a, b) => a.faculty.department.localeCompare(b.faculty.department) || a.faculty.name.localeCompare(b.faculty.name));
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead><tr><th>Faculty</th><th>Department</th><th className="num">Pubs</th><th className="num">Grants</th><th className="num">FDP h</th><th className="num">Conf.</th><th className="num">Awards</th><th className="num">Score</th></tr></thead>
        <tbody>{stats.map((s) => <tr key={s.faculty.id}><td><Link to={`/faculty/${s.faculty.id}`}>{s.faculty.title} {s.faculty.name}</Link></td><td>{s.faculty.department}</td><td className="num">{s.publications}</td><td className="num">{s.grantsApplied}{s.grantsSanctioned ? ` (${s.grantsSanctioned})` : ''}</td><td className="num">{s.fdpHours}</td><td className="num">{s.conferences}</td><td className="num">{s.awards}</td><td className="num">{s.score}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

