import { useMemo, useState } from 'react';
import { Alert, Field, PageTitle, Panel, useToast } from '../../components/ui';
import { downloadCsv } from '../../lib/csv';
import { fmtDate, inr } from '../../lib/analytics';
import { currentYear, lastCompletedYear, naacTables, nirfTables, yearLabel } from '../../lib/accreditation';
import type { AccTable } from '../../lib/accreditation';
import { downloadPdf, useStore } from '../../lib/store';

/** NAAC Criterion III and NIRF research data (2026-12-01), for institutions that switch them on (Institution → Reports). */
export function AccreditationReport({ which }: { which: 'naac' | 'nirf' }) {
  const { db } = useStore();
  const today = new Date().toISOString().slice(0, 10);
  const sm = which === 'naac' ? db.settings.academicYearStartMonth : 4;
  // The last completed year by default; up to eight years back, or the current (incomplete) year.
  const choices = Array.from({ length: 9 }, (_, i) => yearLabel(Number(currentYear(today, sm).slice(0, 4)) - i, sm));
  const [end, setEnd] = useState(lastCompletedYear(today, sm));
  const report = useMemo(() => {
    if (which === 'naac') { const r = naacTables(db, end); return { tables: r.tables, period: `Academic years ${r.years[0]} to ${r.years[r.years.length - 1]}`, teachers: r.teachers }; }
    const calEnd = Number(end.slice(0, 4)); // the calendar year in which the chosen financial year starts
    const r = nirfTables(db, end, calEnd);
    return { tables: r.tables, period: `Financial years ${r.fys[0]} to ${r.fys[2]}; calendar years ${r.calendar[0]} to ${r.calendar[2]}`, teachers: 0 };
  }, [db, which, end]);
  const on = db.settings.reports?.[which] === true;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const title = which === 'naac' ? 'NAAC Criterion III: Research' : 'NIRF: Research Data';
  if (!on) return <><PageTitle>{title}</PageTitle><Panel><Alert kind="info">This report is not switched on for your institution. The Office of Research can turn it on under Institution → Reports.</Alert></Panel></>;
  return (
    <>
      <PageTitle sub={which === 'naac' ? 'Research, innovations and extension, year-wise over five academic years, from approved records.' : 'Sponsored research, consultancy, patents and publications in the form NIRF collects them, from approved records.'}>{title}</PageTitle>
      <div className="panel wide no-print" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
        <Field label={which === 'naac' ? 'Five academic years ending' : 'Three financial years ending'}>
          <select value={end} onChange={(e) => setEnd(e.target.value)}>{choices.map((y, i) => <option key={y} value={y}>{y}{i === 0 ? ' (current, incomplete)' : ''}</option>)}</select>
        </Field>
        <div className="btn-row" style={{ marginTop: 0 }}>
          <button className="btn" disabled={busy} onClick={() => void (async () => {
            setBusy(true);
            try {
              const fmt = (t: AccTable) => (v: string | number, i: number) => (t.money[i] && typeof v === 'number' ? inr(v) : typeof v === 'number' ? v.toLocaleString('en-IN') : v);
              await downloadPdf(title, `${report.period} · approved entries of current faculty${which === 'naac' ? ` · ${report.teachers} full-time faculty` : ''}`,
                report.tables.map((t) => ({ heading: t.title, note: t.note, header: t.header, rows: t.rows.map((r) => r.map(fmt(t))), total: t.total?.map(fmt(t)), numeric: t.numeric })),
                ["Check every figure against the accreditation body's current manual before submitting. Anything not entered and approved in UniRise is not counted."]);
            } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
          })()}>{busy ? 'Making PDF…' : 'Download PDF'}</button>
          <button className="btn secondary" onClick={() => window.print()}>Print</button>
        </div>
      </div>
      <article className="cv report">
        <h1>{db.settings.institutionName}</h1>
        <div>{title}: {report.period}</div>
        <div className="muted">Approved entries of current faculty only · generated {fmtDate(today)}{which === 'naac' ? ` · ${report.teachers} full-time faculty` : ''}</div>
        {report.tables.map((t) => <AccTableView key={t.id} t={t} />)}
        <p className="note">Check every figure against the accreditation body's current manual before submitting. UniRise shows what is recorded and approved in it; anything not entered in UniRise is not counted.</p>
      </article>
    </>
  );
}

function AccTableView({ t }: { t: AccTable }) {
  const fmt = (v: string | number, i: number) => (t.money[i] && typeof v === 'number' ? inr(v) : typeof v === 'number' ? v.toLocaleString('en-IN') : v);
  return (
    <section>
      <h2 style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <span>{t.title}</span>
        <button type="button" className="btn secondary sm no-print" disabled={!t.rows.length} onClick={() => downloadCsv(t.title, t.header, t.total ? [...t.rows, t.total] : t.rows)}>CSV</button>
      </h2>
      {t.note && <p className="note">{t.note}</p>}
      {t.rows.length ? (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr>{t.header.map((h, i) => <th key={h} className={t.numeric[i] ? 'num' : ''}>{h}</th>)}</tr></thead>
            <tbody>{t.rows.map((r, k) => <tr key={k}>{r.map((v, i) => <td key={i} className={t.numeric[i] ? 'num' : ''}>{fmt(v, i)}</td>)}</tr>)}</tbody>
            {t.total && <tfoot><tr>{t.total.map((v, i) => <td key={i} className={t.numeric[i] ? 'num' : ''}>{fmt(v, i)}</td>)}</tr></tfoot>}
          </table>
        </div>
      ) : <p className="muted">None recorded in this period.</p>}
    </section>
  );
}
