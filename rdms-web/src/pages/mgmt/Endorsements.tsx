import { useCallback, useEffect, useState } from 'react';
import { Alert, Field, PageTitle, Panel, TextArea, useToast } from '../../components/ui';
import { adminApi } from '../../lib/store';
import { ENTITIES } from '../../lib/entities';
import type { AnyRecord, EntityKind } from '../../lib/types';
import { fmtDate } from '../../lib/analytics';

type Waiting = AnyRecord & { kind: EntityKind; step: string; facultyName: string; department: string };

/** One entry waiting for this endorser: its details and files, then Endorse or Return with a remark. */
function Entry({ r, onDone }: { r: Waiting; onDone: () => void }) {
  const toast = useToast();
  const cfg = ENTITIES[r.kind];
  const [remark, setRemark] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitted = [...r.history].reverse().find((h) => h.action === 'Submitted' || h.action === 'Resubmitted');
  const act = async (decision: 'Endorse' | 'Return') => {
    if (decision === 'Return' && !remark.trim()) { setError('Write what needs correcting.'); return; }
    setBusy(true); setError('');
    try {
      await adminApi('POST', `/endorsements/${r.kind}/${encodeURIComponent(r.id)}`, { decision, remark });
      toast(decision === 'Endorse' ? `${cfg.label} ${r.id} endorsed.` : `${cfg.label} ${r.id} returned to ${r.facultyName}.`);
      onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Panel size="wide" title={<>{cfg.label} {r.id} <span className="muted" style={{ fontWeight: 400 }}>· {r.facultyName}, {r.department}{submitted ? ` · submitted ${fmtDate(submitted.at)}` : ''}</span></>}>
      <p className="note" style={{ marginTop: 0 }}>Waiting for your endorsement as <b>{r.step}</b>. After you endorse it, it goes on to the next step, then to the Office of Research for approval.</p>
      <dl className="kv">{cfg.details(r).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {r.history.filter((h) => h.remark).length > 0 && (
        <div className="note">{r.history.filter((h) => h.remark).map((h, i) => <p key={i} style={{ margin: '4px 0' }}><b>{h.by}</b> ({h.action}, {fmtDate(h.at)}): {h.remark}</p>)}</div>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      <Field label="Remark" hint="Required when returning it. The faculty member and the Office of Research see it."><TextArea value={remark} onChange={setRemark} /></Field>
      <div className="btn-row left">
        <button className="btn ok" disabled={busy} onClick={() => void act('Endorse')}>Endorse</button>
        <button className="btn warn" disabled={busy} onClick={() => void act('Return')}>Return for changes</button>
      </div>
    </Panel>
  );
}

/** Heads of Department and Deans: entries waiting for their endorsement before the Office of Research approves them (2026-12-01). */
export function EndorsementsPage() {
  const [list, setList] = useState<Waiting[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => { adminApi<{ entries: Waiting[] }>('GET', '/endorsements').then((d) => setList(d.entries)).catch((e) => setError((e as Error).message)); }, []);
  useEffect(load, [load]);
  return (
    <>
      <PageTitle sub="Entries from your department or school that wait for your endorsement before the Office of Research reviews them.">Endorsements</PageTitle>
      {error && <Panel><Alert kind="error">{error}</Alert></Panel>}
      {list && !list.length && <Panel><p className="muted" style={{ margin: 0 }}>Nothing is waiting for you.</p></Panel>}
      {list?.map((r) => <Entry key={`${r.kind}-${r.id}`} r={r} onDone={load} />)}
    </>
  );
}
