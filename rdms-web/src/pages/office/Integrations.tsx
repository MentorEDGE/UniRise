import { useCallback, useEffect, useState } from 'react';
import { Alert, Field, Input, PageTitle, Panel, Select, useToast } from '../../components/ui';
import { integrations } from '../../lib/store';
import type { Integrations } from '../../lib/store';
import { fmtDate } from '../../lib/analytics';

const EVENT_LABEL: Record<string, string> = {
  'record.submitted': 'An entry is submitted or resubmitted',
  'record.approved': 'An entry is approved',
  'record.changes_requested': 'Changes are requested on an entry',
  'record.rejected': 'An entry is rejected',
  'profile.submitted': 'A profile update is submitted',
  'profile.approved': 'A profile update is approved',
  'profile.changes_requested': 'Changes are requested on a profile update',
  'profile.rejected': 'A profile update is rejected',
};
const when = (iso: string | null) => (iso ? `${fmtDate(iso)} ${new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'Never');

/** A secret shown once, with a copy button. */
function ShownOnce({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Alert kind="success">
      <p style={{ marginTop: 0 }}><b>{label}</b>: copy it now. It is shown only this once; UniRise keeps only a scrambled form of it.</p>
      <code style={{ display: 'block', overflowWrap: 'anywhere', padding: '6px 8px', margin: '6px 0' }}>{value}</code>
      <div className="btn-row left">
        <button type="button" className="btn secondary sm" onClick={() => navigator.clipboard?.writeText(value).then(() => setCopied(true)).catch(() => {})}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="btn secondary sm" onClick={onDone}>Done</button>
      </div>
    </Alert>
  );
}

/** Links to other systems (2026-12-01): integration keys for the institution's own systems, and the webhook. */
export function IntegrationSettings() {
  const toast = useToast();
  const [data, setData] = useState<Integrations | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'sync'>('read');
  const [shown, setShown] = useState<{ label: string; value: string } | null>(null);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [enabled, setEnabled] = useState(true);
  const load = useCallback(() => {
    integrations.get().then((d) => { setData(d); setUrl(d.webhook?.url ?? ''); setEvents(d.webhook?.events ?? ['record.approved']); setEnabled(d.webhook?.enabled ?? true); })
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);
  const run = async (f: () => Promise<void>) => { setError(''); try { await f(); } catch (e) { setError((e as Error).message); } };
  if (!data) return <><PageTitle>Integrations</PageTitle><Panel>{error ? <Alert kind="error">{error}</Alert> : <p className="muted">Loading…</p>}</Panel></>;
  return (
    <>
      <PageTitle sub="Connect your institution's own systems, such as HR, ERP or a research portal, to UniRise.">Integrations</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {shown && <ShownOnce label={shown.label} value={shown.value} onDone={() => setShown(null)} />}
      <Panel title="Integration keys" size="wide">
        <p className="note" style={{ marginTop: 0 }}>A key lets one of your systems use the UniRise API. <b>Read</b> keys can read faculty profiles and approved records. <b>Read and sync faculty</b> keys can also create, update and mark faculty as left, from your HR records. Your IT team will need the key and the API guide.</p>
        {data.keys.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Name</th><th>Can</th><th>Created</th><th>Last used</th><th /></tr></thead>
            <tbody>{data.keys.map((k) => (
              <tr key={k.id}>
                <td>{k.name}</td>
                <td>{k.scope === 'full' ? 'Everything (main service key)' : k.scope === 'sync' ? 'Read and sync faculty' : 'Read'}</td>
                <td>{fmtDate(k.createdAt)}{k.createdBy ? ` · ${k.createdBy}` : ''}</td>
                <td>{when(k.lastUsedAt)}</td>
                <td>{k.scope !== 'full' && <button type="button" className="link-btn" onClick={() => void run(async () => { await integrations.revokeKey(k.id); toast('Key revoked. It stops working at once.'); load(); })}>Revoke</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <form className="grid" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await integrations.newKey(name.trim(), scope); setShown({ label: `Key for ${name.trim()}`, value: r.key }); setName(''); load(); }); }}>
          <Field label="System" hint="For example: HR system, ERP, Library portal"><Input value={name} onChange={setName} /></Field>
          <Field label="It may"><Select value={scope} onChange={(v) => setScope(v as 'read' | 'sync')} options={[{ value: 'read', label: 'Read' }, { value: 'sync', label: 'Read and sync faculty' }]} /></Field>
          <div className="btn-row left" style={{ alignSelf: 'end', marginTop: 0 }}><button className="btn" type="submit" disabled={!name.trim()}>Create key</button></div>
        </form>
      </Panel>
      <Panel title="Webhook" size="wide">
        <p className="note" style={{ marginTop: 0 }}>UniRise can tell your system straight away when something happens, by sending it a signed message at this address. Your system checks the signature with the secret.</p>
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await integrations.saveWebhook(url.trim(), events, enabled); if (r.secret) setShown({ label: 'Webhook secret', value: r.secret }); toast('Webhook saved.'); load(); }); }}>
          <Field label="Address" hint="Must start with https://"><Input value={url} onChange={setUrl} placeholder="https://erp.your-institution.edu/unirise-events" /></Field>
          <fieldset className="weight-group"><legend>Send a message when</legend>
            {data.events.map((ev) => (
              <label key={ev} className="check-row"><input type="checkbox" checked={events.includes(ev)} onChange={(e) => setEvents(e.target.checked ? [...events, ev] : events.filter((x) => x !== ev))} /><span>{EVENT_LABEL[ev] ?? ev} <span className="muted">· {ev}</span></span></label>
            ))}
          </fieldset>
          <label className="check-inline"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Sending is on</label>
          <div className="btn-row left">
            <button className="btn ok" type="submit" disabled={!url.trim() || !events.length}>Save webhook</button>
            {data.webhook && <>
              <button type="button" className="btn secondary" onClick={() => void run(async () => { const r = await integrations.testWebhook(); toast(r.delivered ? 'Test message delivered.' : `Test message not delivered${r.statusCode ? ` (your system answered ${r.statusCode})` : ''}.`); load(); })}>Send a test</button>
              <button type="button" className="btn secondary" onClick={() => void run(async () => { const r = await integrations.saveWebhook(url.trim(), events, enabled, true); if (r.secret) setShown({ label: 'New webhook secret', value: r.secret }); load(); })}>New secret</button>
              <button type="button" className="btn danger" onClick={() => void run(async () => { await integrations.removeWebhook(); toast('Webhook removed.'); load(); })}>Remove</button>
            </>}
          </div>
        </form>
        {data.deliveries.length > 0 && <>
          <h3 style={{ marginBottom: 6 }}>Recent messages</h3>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>When</th><th>Event</th><th className="num">Try</th><th>Result</th></tr></thead>
            <tbody>{data.deliveries.map((d) => (
              <tr key={`${d.id}-${d.attempt}`}><td>{when(d.at)}</td><td>{d.event}</td><td className="num">{d.attempt}</td>
                <td>{d.statusCode && d.statusCode >= 200 && d.statusCode < 300 ? <span className="badge Approved">Delivered</span> : <span className="badge Rejected">{d.error ?? 'Failed'}</span>}</td></tr>
            ))}</tbody>
          </table></div>
          <p className="note">A message that is not delivered is tried again after 1 and 5 minutes.</p>
        </>}
      </Panel>
    </>
  );
}
