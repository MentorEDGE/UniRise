import { useEffect, useState } from 'react';
import { Alert, Field, Input, NumberInput, PageTitle, Panel, Select, Tabs, TextArea, useToast } from '../../components/ui';
import { hasSchools, schoolOf } from '../../lib/org';
import { ENDORSE_NAME, ENTITY_LABEL, OPTION_LISTS, SEED_MONEY_MAX_LIMIT, kindOn, limitsOf, listOf } from '../../lib/types';
import type { EndorseStep } from '../../lib/types';
import type { AnyRecord, CustomField, EntityKind, ListKey } from '../../lib/types';

const RECORD_KINDS: EntityKind[] = ['publications', 'grants', 'seedMoney', 'fdps', 'conferences', 'awards', 'ipr'];
import { DEFAULT_WEIGHTS } from '../../lib/seed';
import { REPORT_GROUP_TITLE, REPORTS } from '../../lib/reports';
import { addNotice, adminApi, deleteNotice, mailSender, saveSettings, useStore } from '../../lib/store';
import type { MailSender } from '../../lib/store';
import type { Settings, Targets, Weights } from '../../lib/types';
import { MONTHS } from '../../lib/types';
import { fmtDate, plural } from '../../lib/analytics';

/** Institution & Departments, Targets & Scoring and Notices: administered by the institution's Office of Research. */
function useSettingsDraft() {
  const { db } = useStore();
  const toast = useToast();
  const [s, setS] = useState<Settings>(() => structuredClone(db.settings));
  const [error, setError] = useState('');
  const save = async () => { try { await saveSettings(s); setError(''); toast('Settings saved.'); } catch (e) { setError((e as Error).message); } };
  return { s, setS, save, error, db };
}

export function InstitutionSettings() {
  const { s, setS, save, error, db } = useSettingsDraft();
  const [newDept, setNewDept] = useState('');
  const [newSchool, setNewSchool] = useState('');
  const inUse = (d: string) => db.faculty.some((f) => f.department === d);
  const schools = s.schools ?? [];
  /** Puts a department in a school (and takes it out of any other). */
  const moveTo = (d: string, school: string) => setS({ ...s, schools: schools.map((x) => ({ ...x, departments: x.name === school ? [...x.departments.filter((y) => y !== d), d] : x.departments.filter((y) => y !== d) })) });
  return (
    <>
      <PageTitle sub="The institution's name, its schools (for a university) and its departments, as shown across UniRise.">Institution & Departments</PageTitle>
      <Panel title="Institution" size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        <div className="grid">
          <Field label="Institution name" required className="span2" hint="Shown in the header instead of a logo"><Input value={s.institutionName} onChange={(v) => setS({ ...s, institutionName: v })} /></Field>
          <Field label="Tagline" className="span2"><Input value={s.institutionTagline} onChange={(v) => setS({ ...s, institutionTagline: v })} /></Field>
          <Field label="Academic year starts in"><select value={s.academicYearStartMonth} onChange={(e) => setS({ ...s, academicYearStartMonth: Number(e.target.value) })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></Field>
          <Field label="Seed money window"><select value={s.seedMoneyWindowOpen ? 'open' : 'closed'} onChange={(e) => setS({ ...s, seedMoneyWindowOpen: e.target.value === 'open' })}><option value="open">Open – accepting proposals</option><option value="closed">Closed for this quarter</option></select></Field>
        </div>
      </Panel>
      <Panel title="Submission rules" size="wide">
        <p className="note" style={{ marginTop: 0 }}>Rules checked when faculty submit. A change applies to new submissions; entries already submitted are not affected.</p>
        <div className="grid">
          <Field label="Seed money limit per proposal (₹)" hint="The most a seed money proposal may request"><NumberInput value={limitsOf(s).seedMoneyMax} min={1} max={SEED_MONEY_MAX_LIMIT} onChange={(v) => setS({ ...s, limits: { ...limitsOf(s), seedMoneyMax: v } })} /></Field>
          <Field label="Full text of publications"><select value={limitsOf(s).pdfRequired ? 'required' : 'optional'} onChange={(e) => setS({ ...s, limits: { ...limitsOf(s), pdfRequired: e.target.value === 'required' } })}><option value="required">Required before submitting (books excepted)</option><option value="optional">Optional</option></select></Field>
        </div>
      </Panel>
      <Panel title="Record types" size="wide">
        <p className="note" style={{ marginTop: 0 }}>The kinds of research activity your institution records. A type that is switched off disappears from every menu and form, and no new entries of it can be made. Entries already made stay in the records.</p>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          {RECORD_KINDS.map((k) => (
            <label key={k} className="check-row">
              <input type="checkbox" checked={kindOn(s, k)} onChange={(e) => setS({ ...s, features: { ...(s.features ?? {}), [k]: e.target.checked } })} />
              <span><b>{ENTITY_LABEL[k]}</b> <span className="muted">· {plural((db[k] as AnyRecord[]).length, 'entry', 'entries')}</span></span>
            </label>
          ))}
        </div>
      </Panel>
      <Panel title="Schools" size="wide">
        <p className="note" style={{ marginTop: 0 }}>For a university organised in schools (or faculties), each holding some of the departments. Leave this empty for an institute or college. With schools, every list that can be narrowed by department can also be narrowed to a whole school.</p>
        {schools.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>School</th><th className="num">Departments</th><th className="num">Faculty</th><th /></tr></thead>
            <tbody>{schools.map((sc) => (
              <tr key={sc.name}><td>{sc.name}</td><td className="num">{sc.departments.length}</td>
                <td className="num">{db.faculty.filter((f) => sc.departments.includes(f.department)).length}</td>
                <td><button className="link-btn" disabled={sc.departments.length > 0} title={sc.departments.length ? 'Move its departments to another school first' : undefined}
                  onClick={() => setS({ ...s, schools: schools.filter((x) => x.name !== sc.name) })}>Remove</button></td></tr>
            ))}</tbody>
          </table></div>
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <div style={{ flex: 1 }}><Input value={newSchool} onChange={setNewSchool} placeholder="New school name, e.g. School of Engineering" aria-label="New school" /></div>
          <button className="btn" onClick={() => { const n = newSchool.trim(); if (n && !schools.some((x) => x.name.toLowerCase() === n.toLowerCase())) { setS({ ...s, schools: [...schools, { name: n, departments: [] }] }); setNewSchool(''); } }}>Add school</button>
        </div>
      </Panel>
      <Panel title="Departments" size="wide">
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Department</th>{schools.length > 0 && <th>School</th>}<th className="num">Faculty</th><th /></tr></thead>
          <tbody>{s.departments.map((d) => (
            <tr key={d}><td>{d}</td>
              {schools.length > 0 && <td><Select value={schoolOf(s, d)} onChange={(v) => moveTo(d, v)} options={schools.map((x) => x.name)} placeholder="Choose a school…" aria-label={`School of ${d}`} /></td>}
              <td className="num">{db.faculty.filter((f) => f.department === d).length}</td>
              <td><button className="link-btn" disabled={inUse(d)} title={inUse(d) ? 'Move its faculty to another department first' : undefined}
                onClick={() => setS({ ...s, departments: s.departments.filter((x) => x !== d), schools: schools.map((x) => ({ ...x, departments: x.departments.filter((y) => y !== d) })) })}>Remove</button></td></tr>
          ))}</tbody>
        </table></div>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <div style={{ flex: 1 }}><Input value={newDept} onChange={setNewDept} placeholder="New department name" aria-label="New department" /></div>
          <button className="btn" onClick={() => { const d = newDept.trim(); if (d && !s.departments.includes(d)) { setS({ ...s, departments: [...s.departments, d] }); setNewDept(''); } }}>Add</button>
        </div>
        {schools.length > 0 && s.departments.some((d) => !schoolOf(s, d)) && <p className="note">Choose a school for every department before saving.</p>}
      </Panel>
      <div className="btn-row"><button className="btn ok" onClick={save}>Save settings</button></div>
      <EmailSenderSettings />
    </>
  );
}

/** Score weights, grouped the way the activities appear across UniRise. */
const WEIGHT_GROUPS: { title: string; items: [keyof Weights, string][] }[] = [
  { title: 'Publications', items: [['q1', 'Journal – Q1'], ['q2', 'Journal – Q2'], ['q3', 'Journal – Q3'], ['q4', 'Journal – Q4'], ['otherJournal', 'Journal – unranked'], ['book', 'Book'], ['chapter', 'Book chapter'], ['confPaper', 'Conference paper'], ['techReport', 'Technical report']] },
  { title: 'Grants & seed money', items: [['grantSanctioned', 'Grant sanctioned (base)'], ['grantPerLakh', 'Per ₹1 lakh sanctioned (max +20)'], ['seedMoney', 'Seed money approved']] },
  { title: 'Faculty development programmes', items: [['fdpAttended', 'Attended'], ['fdpOrganised', 'Organised'], ['fdpResource', 'Resource person']] },
  { title: 'Conferences', items: [['confPresented', 'Paper / poster presented'], ['confInvited', 'Invited talk / keynote'], ['confChair', 'Session chair'], ['confAttended', 'Attended'], ['confOrganised', 'Organised']] },
  { title: 'Honours & awards', items: [['awardInternational', 'International'], ['awardNational', 'National'], ['awardOther', 'State / institutional']] },
  { title: 'Intellectual property', items: [['patentGranted', 'Patent – granted'], ['patentFiled', 'Patent – filed / published'], ['design', 'Design – registered'], ['copyright', 'Copyright – registered'], ['trademark', 'Trademark – registered'], ['ipOther', 'Other IP – granted / registered']] },
];
const TARGET_LABELS: [keyof Targets, string][] = [['publicationsPerFaculty', 'Publications per faculty'], ['fdpHoursPerFaculty', 'FDP hours per faculty'], ['conferencesPerFaculty', 'Conferences per faculty'], ['grantAppliedPerFaculty', 'Grant proposals per faculty']];

export function TargetSettings() {
  const { s, setS, save, error } = useSettingsDraft();
  return (
    <>
      <PageTitle sub="Annual targets per faculty member, and the points each kind of approved activity earns.">Targets & Scoring</PageTitle>
      <Panel title="Annual targets (per faculty, per academic year)" size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        <div className="grid">{TARGET_LABELS.map(([k, l]) => <Field key={k} label={l}><NumberInput value={s.targets[k]} min={0} step="0.5" onChange={(v) => setS({ ...s, targets: { ...s.targets, [k]: v } })} /></Field>)}</div>
      </Panel>
      <Panel title="Performance score weights" size="wide">
        <p className="note">Points for each approved entry. Co-authors each get the full points; sanctioned grant points are not split. Faculty can see their own score and their department average, not other people's scores.</p>
        {WEIGHT_GROUPS.map((g) => (
          <fieldset key={g.title} className="weight-group">
            <legend>{g.title}</legend>
            <div className="grid">{g.items.map(([k, l]) => <Field key={k} label={l}><NumberInput value={s.weights[k]} min={0} step="0.5" onChange={(v) => setS({ ...s, weights: { ...s.weights, [k]: v } })} /></Field>)}</div>
          </fieldset>
        ))}
        <div className="btn-row left"><button className="btn secondary sm" onClick={() => setS({ ...s, weights: { ...DEFAULT_WEIGHTS } })}>Restore default weights</button></div>
      </Panel>
      <div className="btn-row"><button className="btn ok" onClick={save}>Save targets & weights</button></div>
    </>
  );
}

/** Endorsement before approval (2026-12-01): which record types need the Head of Department and/or the Dean first, and who they are. */
export function ApprovalStepsPage() {
  const { s, setS, save, error } = useSettingsDraft();
  const [people, setPeople] = useState<{ id: string; name: string; role: string; status: string; designation?: string }[]>([]);
  useEffect(() => { adminApi<{ id: string; name: string; role: string; status: string; designation?: string }[]>('GET', '/office/users').then((u) => setPeople(u.filter((x) => x.role === 'management' && x.status === 'active'))).catch(() => {}); }, []);
  const ap = s.approvals ?? {};
  const steps = ap.steps ?? {};
  const setStep = (k: EntityKind, step: EndorseStep, on: boolean) => {
    const now = new Set(steps[k] ?? []); if (on) now.add(step); else now.delete(step);
    setS({ ...s, approvals: { ...ap, steps: { ...steps, [k]: (['hod', 'dean'] as const).filter((x) => now.has(x)) } } });
  };
  const pick = (which: 'hods' | 'deans', unit: string, id: string) => setS({ ...s, approvals: { ...ap, [which]: { ...(ap[which] ?? {}), [unit]: id } } });
  const chooser = (which: 'hods' | 'deans', unit: string) => (
    <select value={ap[which]?.[unit] ?? ''} onChange={(e) => pick(which, unit, e.target.value)} aria-label={`${which === 'hods' ? 'Head of' : 'Dean of'} ${unit}`}>
      <option value="">Nobody (step skipped)</option>
      {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.designation ? ` · ${p.designation}` : ''}</option>)}
    </select>
  );
  return (
    <>
      <PageTitle sub="Entries can be endorsed by the Head of Department, then the Dean, before the Office of Research approves them.">Approval Steps</PageTitle>
      <Panel title="Which entries need endorsement" size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        <p className="note" style={{ marginTop: 0 }}>For each kind of entry, choose who endorses it after the faculty member submits it. The Office of Research always gives the final approval. A step is skipped for a department or school with nobody named below.</p>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Entry</th><th>{ENDORSE_NAME.hod}</th><th>{ENDORSE_NAME.dean}</th></tr></thead>
          <tbody>{RECORD_KINDS.filter((k) => kindOn(s, k)).map((k) => (
            <tr key={k}><td>{ENTITY_LABEL[k]}</td>
              {(['hod', 'dean'] as const).map((st) => <td key={st}><input type="checkbox" aria-label={`${ENTITY_LABEL[k]}: ${ENDORSE_NAME[st]}`} checked={(steps[k] ?? []).includes(st)} disabled={st === 'dean' && !s.schools?.length} onChange={(e) => setStep(k, st, e.target.checked)} /></td>)}</tr>
          ))}</tbody>
        </table></div>
        {!s.schools?.length && <p className="note">Dean endorsement needs schools: add them under Institution &amp; Departments.</p>}
      </Panel>
      <Panel title="Heads of Department" size="wide">
        <p className="note" style={{ marginTop: 0 }}>Choose a Top-Level Management account for each department. Add one under User Management if needed.</p>
        <div className="grid">{s.departments.map((d) => <Field key={d} label={d}>{chooser('hods', d)}</Field>)}</div>
      </Panel>
      {!!s.schools?.length && (
        <Panel title="Deans" size="wide">
          <div className="grid">{s.schools.map((sc) => <Field key={sc.name} label={sc.name}>{chooser('deans', sc.name)}</Field>)}</div>
        </Panel>
      )}
      <div className="btn-row"><button className="btn ok" onClick={save}>Save approval steps</button></div>
    </>
  );
}

/** Which reports the institution uses (2026-12-01): any of the standard reports can be switched off, and the NAAC and NIRF reports on. */
export function ReportSettingsPage() {
  const { s, setS, save, error, db } = useSettingsDraft();
  const r = s.reports ?? {};
  const hidden = new Set(r.hidden ?? []);
  const setHidden = (ids: string[], off: boolean) => {
    const next = new Set(hidden);
    for (const id of ids) { if (off) next.add(id); else next.delete(id); }
    setS({ ...s, reports: { ...r, hidden: [...next] } });
  };
  const groups = Object.keys(REPORT_GROUP_TITLE).filter((g) => kindOn(s, g as EntityKind));
  return (
    <>
      <PageTitle sub="The reports your institution uses. Switched-off reports disappear from every report page; nothing is deleted.">Reports</PageTitle>
      <Panel title="Accreditation reports" size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        <p className="note" style={{ marginTop: 0 }}>Reports in the form the accreditation bodies ask for, built from approved records. Switched on, they appear under Reports for the Office of Research and Top-Level Management.</p>
        <label className="check-row"><input type="checkbox" checked={r.naac === true} onChange={(e) => setS({ ...s, reports: { ...r, naac: e.target.checked } })} />
          <span><b>NAAC Criterion III: Research</b> <span className="muted">· grants, papers and books per teacher, patents, events and awards, year-wise over five academic years</span></span></label>
        <label className="check-row"><input type="checkbox" checked={r.nirf === true} onChange={(e) => setS({ ...s, reports: { ...r, nirf: e.target.checked } })} />
          <span><b>NIRF: Research data</b> <span className="muted">· sponsored research and consultancy by financial year; patents and publications by calendar year</span></span></label>
      </Panel>
      {groups.map((g) => {
        const defs = REPORTS.filter((d) => d.group === g && (!d.needsSchools || hasSchools(s)));
        const on = defs.filter((d) => !hidden.has(d.id)).length;
        return (
          <Panel key={g} size="wide" title={<>{REPORT_GROUP_TITLE[g]} <span className="muted" style={{ fontWeight: 400 }}>· {on} of {defs.length} on</span></>}>
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
              {defs.map((d) => (
                <label key={d.id} className="check-row">
                  <input type="checkbox" checked={!hidden.has(d.id)} onChange={(e) => setHidden([d.id], !e.target.checked)} />
                  <span>{d.title} <span className="muted">· {d.mode === 'group' ? 'summary' : 'list'}</span></span>
                </label>
              ))}
            </div>
            <div className="btn-row left">
              <button type="button" className="btn secondary sm" disabled={on === defs.length} onClick={() => setHidden(defs.map((d) => d.id), false)}>All on</button>
              <button type="button" className="btn secondary sm" disabled={on === 0} onClick={() => setHidden(defs.map((d) => d.id), true)}>All off</button>
            </div>
          </Panel>
        );
      })}
      <p className="note">{db.settings.reports?.hidden?.length ? `${db.settings.reports.hidden.length} reports are switched off now.` : 'All reports are on now.'}</p>
      <div className="btn-row"><button className="btn ok" onClick={save}>Save reports</button></div>
    </>
  );
}

export function NoticeSettings() {
  const { db } = useStore();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      <PageTitle sub="Announcements shown to every faculty member on their workspace.">Notices</PageTitle>
      <Panel title="Post a notice to all faculty">
        {error && <Alert kind="error">{error}</Alert>}
        <Field label="Title" required><Input value={title} onChange={setTitle} /></Field>
        <Field label="Message"><TextArea value={body} onChange={setBody} /></Field>
        <div className="btn-row"><button className="btn" onClick={async () => { try { await addNotice(title, body); setTitle(''); setBody(''); setError(''); toast('Notice posted.'); } catch (e) { setError((e as Error).message); } }}>Post notice</button></div>
      </Panel>
      <Panel title="Current notices">
        {db.notices.map((n) => (
          <div key={n.id} className="notice" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <div><b>{n.title}</b>{n.body} <small>· {fmtDate(n.at)}</small></div>
            <button className="link-btn" onClick={() => { if (confirm('Remove this notice?')) deleteNotice(n.id).catch((e) => setError((e as Error).message)); }}>Remove</button>
          </div>
        ))}
        {!db.notices.length && <p className="muted">No notices.</p>}
      </Panel>
    </>
  );
}


const FIELD_TYPES: { value: CustomField['type']; label: string }[] = [
  { value: 'text', label: 'Text' }, { value: 'number', label: 'Number' }, { value: 'date', label: 'Date' },
  { value: 'yesno', label: 'Yes / No' }, { value: 'choice', label: 'Choice from a list' },
];

/**
 * Institution → Custom Fields (G29): up to 10 extra fields per record type. They appear on the entry form above the
 * Save buttons and in the record's details; the API checks them (required to submit, type, options).
 */
export function CustomFieldSettings() {
  const { s, setS, save, error } = useSettingsDraft();
  const [kind, setKind] = useState<EntityKind>('publications');
  const fields = s.customFields?.[kind] ?? [];
  const setFields = (next: CustomField[]) => setS({ ...s, customFields: { ...(s.customFields ?? {}), [kind]: next } });
  const change = (i: number, patch: Partial<CustomField>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, d: number) => { const next = [...fields]; const [f] = next.splice(i, 1); next.splice(i + d, 0, f); setFields(next); };
  return (
    <>
      <PageTitle sub="Extra fields your institution needs on an entry, beyond the standard ones. Faculty fill them in on the form; the Office of Research sees them when reviewing.">Custom Fields</PageTitle>
      <Panel size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        <Tabs value={kind} onChange={setKind} tabs={RECORD_KINDS.map((k) => ({ id: k, label: `${ENTITY_LABEL[k]}${s.customFields?.[k]?.length ? ` (${s.customFields[k]!.length})` : ''}` }))} />
        {fields.length === 0 && <p className="note">No custom fields for {ENTITY_LABEL[kind].toLowerCase()} entries yet.</p>}
        {fields.map((f, i) => (
          <fieldset key={f.id || `new-${i}`} className="custom-def">
            <div className="grid g2">
              <Field label="Label" required><Input value={f.label} onChange={(v) => change(i, { label: v })} placeholder="e.g. Funding scheme code" /></Field>
              <Field label="Type"><Select value={f.type} onChange={(v) => change(i, { type: v as CustomField['type'], options: v === 'choice' ? f.options ?? [] : undefined })} options={FIELD_TYPES} /></Field>
              {f.type === 'choice' && (
                <Field label="Options" hint="One per line, up to 20" className="span2">
                  <TextArea value={(f.options ?? []).join('\n')} onChange={(v) => change(i, { options: v.split('\n').slice(0, 21) })} /> {/* kept as typed (blank lines too, so Enter works); the API trims and drops blanks */}
                </Field>
              )}
            </div>
            <div className="btn-row left">
              <label className="check-inline"><input type="checkbox" checked={f.required} onChange={(e) => change(i, { required: e.target.checked })} /> Required to submit</label>
              <button type="button" className="link-btn" disabled={i === 0} onClick={() => move(i, -1)}>Move up</button>
              <button type="button" className="link-btn" disabled={i === fields.length - 1} onClick={() => move(i, 1)}>Move down</button>
              <button type="button" className="link-btn" onClick={() => setFields(fields.filter((_, j) => j !== i))}>Remove</button>
            </div>
          </fieldset>
        ))}
        <div className="btn-row left">
          <button type="button" className="btn secondary" disabled={fields.length >= 10} onClick={() => setFields([...fields, { id: '', label: '', type: 'text', required: false }])}>+ Add field</button>
          {fields.length >= 10 && <span className="muted">Up to 10 fields per record type.</span>}
        </div>
        <p className="note">Removing a field hides it everywhere; values already entered are kept with the entries. Renaming keeps the values.</p>
      </Panel>
      <div className="btn-row"><button className="btn ok" onClick={save}>Save settings</button></div>
    </>
  );
}

/**
 * Institution → Option Lists (G30): the institution's own wording of five plain-label lists. Lists that scoring,
 * reports or the API rely on stay fixed. Entries already made keep their value even if it is no longer in the list.
 */
export function OptionListSettings() {
  const { s, setS, save, error } = useSettingsDraft();
  const keys = Object.keys(OPTION_LISTS) as ListKey[];
  const setList = (k: ListKey, text: string) => setS({ ...s, lists: { ...(s.lists ?? {}), [k]: text.split('\n').slice(0, 51) } });
  return (
    <>
      <PageTitle sub="Word the choices on forms the way your institution does. Entries already made keep their value.">Option Lists</PageTitle>
      <Panel size="wide">
        {error && <Alert kind="error">{error}</Alert>}
        <div className="grid g2">
          {keys.map((k) => {
            const own = !!s.lists?.[k]?.some((x) => x.trim());
            return (
              <Field key={k} label={OPTION_LISTS[k].label} hint={own ? 'Your institution’s list · one per line, up to 50' : 'The default list · edit to make it your own'}>
                <TextArea value={(own ? s.lists![k]! : listOf(s, k)).join('\n')} onChange={(v) => setList(k, v)} />
                {own && <button type="button" className="link-btn" onClick={() => setS({ ...s, lists: { ...(s.lists ?? {}), [k]: [] } })}>Use the default list</button>}
              </Field>
            );
          })}
        </div>
        <p className="note">Fixed lists (publication types, quartiles, levels, conference roles, intellectual property types and conference funding) are used by scoring and reports, so they cannot be changed here.</p>
      </Panel>
      <div className="btn-row"><button className="btn ok" onClick={save}>Save settings</button></div>
    </>
  );
}

/**
 * The Office of Research's own sending address (2026-11-23). UniRise sends no email of its own: welcome emails with
 * temporary passwords, password links and decisions go out from this address once its domain is verified with the
 * DNS records shown, which the institution's IT adds. Until then nothing is emailed.
 */
export function EmailSenderSettings() {
  const { institution } = useStore();
  const toast = useToast();
  const [m, setM] = useState<MailSender | null>(null);
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { mailSender.get().then((r) => { setM(r); setAddress(r.address ?? ''); setName(r.name ?? `Office of Research, ${institution?.name ?? ''}`); }).catch((e) => setError((e as Error).message)); }, [institution?.name]);
  const run = async (f: () => Promise<MailSender | void>, msg: string) => {
    setBusy(true); setError('');
    try { const r = await f(); if (r) setM(r); else setM({ available: m?.available ?? true }); toast(msg); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  if (!m) return <Panel title="Email sender" size="wide">{error ? <Alert kind="error">{error}</Alert> : <p className="muted">Loading…</p>}</Panel>;
  const STATUS: Record<string, [string, string]> = { verified: ['Approved', 'Verified: emails are sent from this address'], pending: ['Submitted', 'Waiting for the DNS records'], failed: ['Rejected', 'Not verified: check the DNS records'] };
  return (
    <Panel title="Email sender" size="wide">
      <p className="note" style={{ marginTop: 0 }}>Emails to your faculty and management — welcome emails with temporary passwords, password links, and approvals, requests for changes and rejections — are sent from <b>your</b> address and signed by the Office of Research. UniRise sends no email of its own: until your address is verified, nothing is emailed and temporary passwords are shown to you instead.</p>
      {!m.available && <Alert kind="info">Email is not available on this server.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {m.status && <p><span className={`badge ${STATUS[m.status][0]}`}>{STATUS[m.status][1]}</span>{m.checkedAt && <span className="muted"> · checked {new Date(m.checkedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>}</p>}
      <div className="grid g2">
        <Field label="Send from (your Office's address)" required hint="For example research@your-institution.edu.in. Replies come back to it."><Input value={address} onChange={setAddress} type="email" placeholder="research@your-institution.edu.in" /></Field>
        <Field label="Sender name" hint="Shown as the sender in people's inboxes."><Input value={name} onChange={setName} /></Field>
      </div>
      <div className="btn-row left">
        <button className="btn ok" disabled={busy || !m.available} onClick={() => run(() => mailSender.set(address, name), 'Email sender saved.')}>{m.address ? 'Save changes' : 'Save and get DNS records'}</button>
        {m.address && <button className="btn secondary" disabled={busy} onClick={() => run(() => mailSender.check(), 'Checked again.')}>Check again</button>}
        {m.address && <button className="btn danger" disabled={busy} onClick={() => confirm('Stop sending email? Nothing will be emailed until an address is verified again.') && run(async () => { await mailSender.remove(); setAddress(''); }, 'Email sender removed.')}>Remove</button>}
      </div>
      {m.status && m.status !== 'verified' && !!m.dns?.length && (
        <>
          <h3 className="panel-title" style={{ marginTop: 16 }}>Give these DNS records to your IT team</h3>
          <p className="note" style={{ marginTop: 0 }}>They prove to email providers that UniRise may send for <b>{m.domain}</b>. Add them in the domain’s DNS settings; verification usually takes from a few minutes to a few hours. Then press “Check again”.</p>
          <div className="table-wrap"><table className="data"><thead><tr><th>Type</th><th>Name</th><th>Value</th></tr></thead>
            <tbody>{m.dns.map((r) => <tr key={r.name}><td>{r.type}</td><td style={{ overflowWrap: 'anywhere' }}><code>{r.name}</code></td><td style={{ overflowWrap: 'anywhere' }}><code>{r.value}</code></td></tr>)}</tbody></table></div>
        </>
      )}
    </Panel>
  );
}
