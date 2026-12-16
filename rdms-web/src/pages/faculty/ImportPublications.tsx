import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, PageTitle, Panel } from '../../components/ui';
import { publicationFromDoi } from '../../lib/doi';
import type { DoiFound, OrcidWork } from '../../lib/doi';
import { adminApi, emptyBase, getDB, saveRecord, useStore } from '../../lib/store';
import type { Publication } from '../../lib/types';
import { blankPublication } from './Entries';
import { selfAuthor } from './entryKit';

/** At most this many in one go: each paper is looked up once, and look-ups are limited per minute. */
const BATCH = 20;
const STATUS_TEXT: Record<string, string> = { Draft: 'draft', Submitted: 'submitted', UnderReview: 'under review', Approved: 'approved', Rework: 'changes requested', Rejected: 'rejected' };

/**
 * Import my publications (2026-12-15): the papers OpenAlex lists under the faculty member's ORCID that are not in
 * UniRise yet. The ones they tick are added as drafts, filled in from Crossref and OpenAlex; they add what the sources
 * don't know (indexing, quartile, the full text) and submit, and a paper that passes the automatic check is Verified.
 */
export function ImportPublications() {
  const { user } = useStore();
  const me = user!.facultyId!;
  const [data, setData] = useState<{ orcid: string; works: OrcidWork[] } | null>(null);
  const [error, setError] = useState('');
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ added: string[]; failed: string[] } | null>(null);
  const load = () => adminApi<{ orcid: string; works: OrcidWork[] }>('GET', '/my/publication-suggestions').then((d) => { setData(d); setError(''); }).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);
  const fresh = data?.works.filter((w) => w.status === 'new') ?? [];
  const toggle = (doi: string) => setPick((p) => { const n = new Set(p); if (n.has(doi)) n.delete(doi); else if (n.size < BATCH) n.add(doi); return n; });
  const add = async () => {
    if (busy || !pick.size) return;
    setBusy(true); setDone(null);
    const added: string[] = [], failed: string[] = [];
    for (const w of fresh.filter((x) => pick.has(x.doi))) {
      try {
        const f = await adminApi<DoiFound>('GET', `/doi-lookup?doi=${encodeURIComponent(w.doi)}`);
        if (!f.found) throw new Error('Crossref and OpenAlex no longer find this DOI.');
        const blank = { ...emptyBase(me), ...blankPublication(me) } as unknown as Publication;
        const { patch } = publicationFromDoi(f, blank, selfAuthor(me), getDB(), true, new Date().getFullYear());
        const rec = { ...blank, ...patch } as Publication;
        if (!rec.entryType) rec.entryType = 'Journal Article';
        if (rec.entryType !== 'Journal Article') rec.quartile = 'NA';
        added.push(await saveRecord('publications', rec, false));
      } catch (e) { failed.push(`${w.title || w.doi}: ${(e as Error).message}`); }
    }
    setDone({ added, failed });
    setPick(new Set());
    setBusy(false);
    void load();
  };
  return (
    <>
      <PageTitle sub="Your papers that OpenAlex lists under your ORCID iD and that are not in UniRise yet. Tick the ones to add: each becomes a draft, filled in from Crossref and OpenAlex.">Import Publications from ORCID</PageTitle>
      <Panel size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        {done && (
          <Alert kind={done.failed.length ? 'error' : 'success'}>
            {done.added.length > 0 && <>Added {done.added.length} draft{done.added.length === 1 ? '' : 's'} ({done.added.join(', ')}). Open each from <Link to="/submissions">My Submissions</Link> to add indexing, quartile and the full text, then submit it. </>}
            {done.failed.length > 0 && <>Not added: {done.failed.join(' · ')}</>}
          </Alert>
        )}
        {!data && !error && <p className="muted">Asking OpenAlex for your papers…</p>}
        {data && !data.orcid && <Alert kind="info">Your ORCID iD is not recorded in UniRise. Ask the Office of Research to add it to your official details, then come back here.</Alert>}
        {data && data.orcid && (
          <>
            <p className="note">ORCID iD <a href={`https://orcid.org/${data.orcid}`} target="_blank" rel="noreferrer">{data.orcid}</a> · {data.works.length} paper{data.works.length === 1 ? '' : 's'} with a DOI in OpenAlex · {fresh.length} not in UniRise yet. Only your ORCID iD is sent to OpenAlex.</p>
            {data.works.length === 0 ? <p className="muted">OpenAlex lists no papers with a DOI under this ORCID iD yet.</p> : (
              <div className="tbl-scroll"><table className="tbl">
                <thead><tr><th style={{ width: 32 }} aria-label="Add" /><th>Title</th><th>Year</th><th>Type</th><th>Journal / venue</th><th>In UniRise</th></tr></thead>
                <tbody>
                  {data.works.map((w) => (
                    <tr key={w.doi}>
                      <td>{w.status === 'new' && <input type="checkbox" aria-label={`Add ${w.title}`} checked={pick.has(w.doi)} disabled={!pick.has(w.doi) && pick.size >= BATCH} onChange={() => toggle(w.doi)} />}</td>
                      <td className="title-cell">{w.title || <span className="muted">(no title)</span>}<div className="muted" style={{ fontSize: 12 }}>{w.doi}</div></td>
                      <td>{w.year ?? '—'}</td>
                      <td>{w.entryType ?? '—'}</td>
                      <td>{w.venue || '—'}</td>
                      <td>{w.status === 'new' ? <span className="muted">Not yet</span>
                        : w.status === 'yours' ? <>Yes, {w.entryId} ({STATUS_TEXT[w.entryStatus] ?? w.entryStatus})</>
                        : <>Entered by a colleague as {w.entryId}. Ask them to add you as an author.</>}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
            {fresh.length > 0 && (
              <div className="btn-row" style={{ alignItems: 'center' }}>
                <button className="btn" disabled={busy || !pick.size} onClick={add}>{busy ? 'Adding…' : `Add ${pick.size || ''} as draft${pick.size === 1 ? '' : 's'}`}</button>
                <button className="btn secondary" type="button" disabled={busy} onClick={() => setPick(new Set(fresh.slice(0, BATCH).map((w) => w.doi)))}>Select {Math.min(BATCH, fresh.length)}{fresh.length > BATCH ? ' (most recent)' : ''}</button>
                <span className="note" style={{ margin: 0 }}>Up to {BATCH} at a time.</span>
              </div>
            )}
          </>
        )}
      </Panel>
    </>
  );
}
