import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, DataTable, PageTitle, Panel } from '../../components/ui';
import type { Column } from '../../components/ui';
import { fmtDate } from '../../lib/analytics';
import { creditedFaculty } from '../../lib/domain';
import { adminApi, useStore } from '../../lib/store';
import type { Author, Publication } from '../../lib/types';

/** One accepted paper with an editorial notice, as GET /api/integrity returns it. */
interface Flagged {
  recordId: string; notice: string; noticeDoi: string | null; noticeDate: string | null; source: string; openAlexRetracted: boolean; firstSeen: string;
  title?: string; venue?: string; year?: number; doi?: string; entryType?: string; authors?: Author[]; facultyId?: string;
}
interface Integrity { flagged: Flagged[]; papersWithDoi: number; checkedAt: string | null }

/** How each notice reads; the retraction-like ones are what NIRF deducts for. */
export const NOTICE_LABEL: Record<string, string> = {
  retraction: 'Retracted', partial_retraction: 'Partly retracted', withdrawal: 'Withdrawn', removal: 'Removed', expression_of_concern: 'Expression of concern',
};
export const isRetractionLike = (notice: string) => notice !== 'expression_of_concern';
export const SOURCE_LABEL = (s: string) => (s === 'retraction-watch' ? 'Retraction Watch, via Crossref' : s === 'openalex' ? 'OpenAlex' : s === 'publisher' ? 'Publisher, via Crossref' : `${s}, via Crossref`);

/**
 * Research integrity (2026-12-17): accepted publications with a retraction, withdrawal or expression of concern on
 * record, for Top-Level Management only (decided 2026-12-08). Checked daily by DOI in Crossref, which carries the
 * Retraction Watch database, with OpenAlex as a second source. The Office of Research and faculty don't see this page
 * or any flag; the API refuses them too.
 */
export function ResearchIntegrity() {
  const { db } = useStore();
  const [data, setData] = useState<Integrity | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    adminApi<Integrity>('GET', '/integrity').then(setData).catch((e: Error) => setError(e.message));
  }, []);

  const facultyOf = (r: Flagged) => creditedFaculty('publications', { authors: r.authors ?? [], facultyId: r.facultyId ?? '' } as unknown as Publication)
    .map((id) => db.faculty.find((f) => f.id === id)).filter((f) => !!f);
  const rows = data?.flagged ?? [];
  const retracted = rows.filter((r) => isRetractionLike(r.notice));
  const concern = rows.filter((r) => !isRetractionLike(r.notice));
  const people = new Set(rows.flatMap((r) => facultyOf(r).map((f) => f.id)));

  const columns: Column<Flagged>[] = [
    { key: 'title', label: 'Paper', value: (r) => r.title ?? r.recordId, render: (r) => (
      <span className="int-paper">
        {r.doi ? <a href={r.doi.startsWith('http') ? r.doi : `https://doi.org/${r.doi}`} target="_blank" rel="noreferrer">{r.title ?? r.recordId}</a> : r.title ?? r.recordId}
        <small className="muted">{r.venue}{r.year ? ` · ${r.year}` : ''}</small>
      </span>
    ) },
    { key: 'faculty', label: 'Faculty', value: (r) => facultyOf(r).map((f) => f.name).join('; '), render: (r) => {
      const fs = facultyOf(r);
      return fs.length ? <span className="int-people">{fs.map((f) => <Link key={f.id} to={`/faculty/${f.id}`}>{f.title} {f.name}</Link>)}</span> : <span className="muted">Former faculty</span>;
    } },
    { key: 'notice', label: 'Notice', value: (r) => NOTICE_LABEL[r.notice] ?? r.notice, render: (r) => (
      <span className={`int-notice ${isRetractionLike(r.notice) ? 'bad' : 'warn'}`}>
        {NOTICE_LABEL[r.notice] ?? r.notice}
        {r.noticeDate && <small> {fmtDate(r.noticeDate)}</small>}
        {r.noticeDoi && <> · <a href={`https://doi.org/${r.noticeDoi}`} target="_blank" rel="noreferrer">notice ↗</a></>}
      </span>
    ) },
    { key: 'source', label: 'Source', value: (r) => SOURCE_LABEL(r.source), render: (r) => <>{SOURCE_LABEL(r.source)}{r.openAlexRetracted && r.source !== 'openalex' && <small className="muted"> · OpenAlex agrees</small>}</> },
  ];

  return (
    <>
      <PageTitle sub="Accepted publications with a retraction, withdrawal or expression of concern on record. Shown to Top-Level Management only.">Research Integrity</PageTitle>
      {error && <Panel><Alert kind="error">{error}</Alert></Panel>}
      {!data && !error && <Panel><p className="muted">Loading…</p></Panel>}
      {data && (
        <>
          <section className="panel wide insights" aria-label="Research integrity summary">
            <div className="ins-stats">
              <div><span>Retracted or withdrawn</span><b>{retracted.length}</b></div>
              <div><span>Expressions of concern</span><b>{concern.length}</b></div>
              <div><span>Faculty involved</span><b>{people.size}</b></div>
              <div><span>Papers checked</span><b>{data.papersWithDoi.toLocaleString('en-IN')}</b></div>
            </div>
            <p className="ins-note">
              {data.checkedAt ? `Checked ${fmtDate(data.checkedAt)}, ` : 'Not checked yet; the check runs daily, '}
              by DOI, against Crossref (which carries the Retraction Watch database) and OpenAlex. Accepted papers without a DOI can’t be checked.
            </p>
          </section>
          <Panel size="wide" title="Papers with a notice">
            {rows.length ? (
              <DataTable rows={rows} columns={columns} rowKey={(r) => r.recordId} exportName="research_integrity" pageSize={20} />
            ) : (
              <Alert kind="success">No retractions or expressions of concern were found among the {data.papersWithDoi.toLocaleString('en-IN')} accepted papers with a DOI.</Alert>
            )}
            <p className="note">
              NIRF deducts marks for retracted papers. Before acting, read the notice and speak with the faculty member: an expression of concern is a warning
              from the publisher, not a retraction, and notices can name the wrong version of a paper. Flags here are not shown to the Office of Research or to faculty.
            </p>
          </Panel>
        </>
      )}
    </>
  );
}
