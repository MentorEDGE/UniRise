import { useEffect, useState } from 'react';
import { Alert } from './ui';
import { fmtDate } from '../lib/analytics';
import { adminApi, reloadData } from '../lib/store';
import { CHECK_BADGE, CHECK_LABEL } from '../lib/doi';
import type { PublicationCheck } from '../lib/doi';
import type { EntityKind } from '../lib/types';

/**
 * What Crossref and OpenAlex say about a paper (a publication, or a conference paper with a DOI), check by check, with
 * a way to check again (2026-12-14). The Office sees it on every entry; since 2026-12-15 the faculty member who made the
 * entry sees it too and can check a draft before submitting. A publication that passes every check is accepted
 * automatically as Verified.
 */
export function PaperCheck({ kind, id, who, check, onChecked }: { kind: EntityKind; id: string; who: 'office' | 'faculty'; check?: PublicationCheck | null; onChecked?: () => void }) {
  const [c, setC] = useState<PublicationCheck | undefined | null>(check);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Given by the caller (the Office's approvals list), or loaded here.
  useEffect(() => {
    if (check !== undefined) { setC(check); return; }
    let live = true;
    adminApi<Record<string, PublicationCheck>>('GET', who === 'office' ? `/office/approvals/${kind}/checks` : '/my/checks')
      .then((all) => { if (live) setC(all[id] ?? null); }).catch(() => { if (live) setC(null); });
    return () => { live = false; };
  }, [check, kind, id, who]);
  const again = async () => {
    setBusy(true); setError('');
    try {
      const res = await adminApi<Omit<PublicationCheck, 'current' | 'checkedAt'>>('POST', who === 'office' ? `/office/approvals/${kind}/${encodeURIComponent(id)}/check` : `/my/checks/${encodeURIComponent(id)}`);
      setC({ ...res, current: true, checkedAt: new Date().toISOString() });
      onChecked?.();
      if (res.status === 'Verified') void reloadData(); // a waiting publication may have just been accepted
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const mark = (ok: boolean | null) => (ok === true ? <span className="ok" aria-label="passed">✓</span> : ok === false ? <span className="no" aria-label="failed">✗</span> : <span className="unk" aria-label="not confirmed">?</span>);
  const auto = kind === 'publications';
  return (
    <div className="panel" style={{ marginTop: 12 }}>
      <h3 className="panel-title">Automatic check {c && <span className={`badge ${CHECK_BADGE[c.status]}`} style={{ marginLeft: 8 }}>{c.current ? CHECK_LABEL[c.status] : 'Out of date'}</span>}</h3>
      {error && <Alert kind="error">{error}</Alert>}
      {c === undefined ? <p className="muted">Loading…</p> : !c ? (
        <p className="muted">{who === 'faculty' ? 'Not checked yet. Check it now to see what Crossref and OpenAlex say before you submit.' : 'Not checked yet. Checks run a few seconds after submission.'}</p>
      ) : (
        <>
          <ul className="check-list">{c.checks.map((x) => <li key={x.name}>{mark(x.ok)}<b>{x.name}</b><span>{x.detail}</span></li>)}</ul>
          <p className="note" style={{ margin: 0 }}>Checked {fmtDate(c.checkedAt)} against {c.found?.sources?.join(' and ') || 'Crossref and OpenAlex'}{c.current ? '' : '. The entry changed after this check: check again'}. Indexing, quartile and impact factor are not checked.</p>
        </>
      )}
      {who === 'faculty' && (
        <p className="note">{auto
          ? <>When you submit, a publication that passes every check is accepted automatically and shows as <b>Verified</b>. Anything else goes to the Office of Research for review.</>
          : <>The Office of Research sees this check when it reviews your entry.</>}</p>
      )}
      <div className="btn-row"><button className="btn secondary sm" disabled={busy} onClick={again}>{busy ? 'Checking…' : c ? 'Check again' : 'Check now'}</button></div>
    </div>
  );
}
