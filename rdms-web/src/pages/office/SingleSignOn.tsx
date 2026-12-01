import { useEffect, useState } from 'react';
import { Alert, Field, Input, PageTitle, Panel, useToast } from '../../components/ui';
import { ssoSettings } from '../../lib/store';
import type { SsoSettings } from '../../lib/store';

/** University single sign-on (2026-12-01): the institution's Google Workspace domains and Microsoft tenant. */
export function SingleSignOnSettings() {
  const toast = useToast();
  const [s, setS] = useState<SsoSettings | null>(null);
  const [domains, setDomains] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { ssoSettings.get().then((x) => { setS(x); setDomains(x.google.domains.join(', ')); }).catch((e) => setError((e as Error).message)); }, []);
  if (!s) return <><PageTitle>Single sign-on</PageTitle><Panel>{error ? <Alert kind="error">{error}</Alert> : <p className="muted">Loading…</p>}</Panel></>;
  const save = async () => {
    setError('');
    try {
      await ssoSettings.save({ google: { on: s.google.on, domains: domains.split(/[\s,]+/).filter(Boolean) }, microsoft: s.microsoft });
      toast('Single sign-on saved.');
    } catch (e) { setError((e as Error).message); }
  };
  const none = !s.available.google && !s.available.microsoft;
  return (
    <>
      <PageTitle sub="Let faculty and staff sign in with their university Google or Microsoft account instead of a UniRise password.">Single sign-on</PageTitle>
      <Panel size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        {none && <Alert kind="info">Single sign-on is not available on this server yet. Ask the UniRise team.</Alert>}
        <p className="note" style={{ marginTop: 0 }}>Only people who already have a UniRise account can sign in this way: it never creates accounts. The email at Google or Microsoft must be the one on their UniRise account. Passwords keep working, and two-step sign-in still applies where it is required.</p>
      </Panel>
      <Panel title="Google Workspace" size="wide">
        <label className="check-inline"><input type="checkbox" disabled={!s.available.google} checked={s.google.on} onChange={(e) => setS({ ...s, google: { ...s.google, on: e.target.checked } })} /> Allow sign-in with Google</label>
        <Field label="Your Google Workspace domains" hint="Only accounts of these domains are accepted, for example abc.edu.in. Separate several with commas.">
          <Input value={domains} onChange={setDomains} placeholder="abc.edu.in" />
        </Field>
      </Panel>
      <Panel title="Microsoft 365" size="wide">
        <label className="check-inline"><input type="checkbox" disabled={!s.available.microsoft} checked={s.microsoft.on} onChange={(e) => setS({ ...s, microsoft: { ...s.microsoft, on: e.target.checked } })} /> Allow sign-in with Microsoft</label>
        <Field label="Your Microsoft tenant ID" hint="Only accounts of your organisation are accepted. Your IT team finds it in Microsoft Entra admin center → Overview (a code like 1a2b3c4d-1234-5678-9abc-1234567890ab). Your IT administrator may also need to approve UniRise for the organisation once.">
          <Input value={s.microsoft.tenantId} onChange={(v) => setS({ ...s, microsoft: { ...s.microsoft, tenantId: v } })} placeholder="1a2b3c4d-1234-5678-9abc-1234567890ab" />
        </Field>
      </Panel>
      <div className="btn-row"><button className="btn ok" onClick={() => void save()} disabled={none}>Save single sign-on</button></div>
    </>
  );
}
