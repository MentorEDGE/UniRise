/**
 * Client state. The browser holds only what the server sent for the signed-in user: their own institution's data,
 * already narrowed to their role. Every change goes to the API, which checks the rules again (src/lib/domain.ts)
 * against the caller's own institution database. Hiding things in the UI is a convenience, not the protection.
 */
import { useSyncExternalStore } from 'react';
import { emptyInstitution } from './seed';
import type { AnyRecord, Biodata, DB, EntityKind, Faculty, Institution, Settings, User } from './types';

export { creditedFaculty, isEditable } from './domain';

const EMPTY: DB = emptyInstitution('', '', []);

interface Snapshot { db: DB; user: User | null; institution: Institution | null; ready: boolean }
let snapshot: Snapshot = { db: EMPTY, user: null, institution: null, ready: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<Snapshot>) => { snapshot = { ...snapshot, ...patch }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };

export const useStore = () => useSyncExternalStore(subscribe, () => snapshot);
export const getDB = () => snapshot.db;
export const getUser = () => snapshot.user;

// ---------- HTTP ----------

export class ApiError extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } }

/**
 * Where the API is. Empty (the default): the same site that serves the pages, as with the prototype server or a proxy.
 * Set VITE_API_BASE at build time when the API has its own address, e.g. https://api.dev-unirise.mentoredge.co.in for
 * the Java API (unirise-api) with the pages on Hostinger (BACKEND_PLAN D4). The session cookie is then sent with
 * credentials: 'include'; it is SameSite=Strict, so it only goes to the same site (mentoredge.co.in).
 *
 * Pages served from a known UniRise web address use that environment's API when nothing was set at build time, so the
 * Hostinger build needs no settings there. Any other address (a local run, the prototype server) keeps the same site.
 */
const KNOWN_APIS: Record<string, string> = { 'dev-unirise.mentoredge.co.in': 'https://api.dev-unirise.mentoredge.co.in' };
const BUILT_API = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE;
export const API_BASE = (BUILT_API ?? (typeof location === 'undefined' ? '' : KNOWN_APIS[location.hostname] ?? '')).replace(/\/$/, '');
const CREDENTIALS: RequestCredentials = API_BASE ? 'include' : 'same-origin';

/** An uploaded file before it is attached to a record (A1b). */
export interface Uploaded { key: string; name: string; size: number }
let uploadsOff = false; // the prototype server and a local Java API without a bucket answer 404: keep file names only

/**
 * Uploads a file for a record: asks the API for a short-lived link, then sends the file straight to the private
 * bucket. Returns null where uploads are not available (then only the name is kept, as before).
 */
export async function uploadFile(file: File): Promise<Uploaded | null> {
  if (uploadsOff) return null;
  let link: { key: string; url: string; headers: Record<string, string> };
  try {
    link = await api('POST', '/uploads', { name: file.name, type: file.type, size: file.size });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { uploadsOff = true; return null; }
    throw e;
  }
  let put: Response;
  try { put = await fetch(link.url, { method: 'PUT', headers: link.headers, body: file }); } catch { throw new ApiError(0, UNREACHABLE); }
  if (!put.ok) throw new ApiError(put.status, 'The file could not be uploaded. Try again.');
  return { key: link.key, name: file.name, size: file.size };
}

/** Opens an uploaded file: the API checks the caller may see its record, then redirects to a 5-minute link. */
export const fileUrl = (key: string) => `${API_BASE}/api/uploads/file?key=${encodeURIComponent(key)}`;

const UNREACHABLE = 'UniRise can’t be reached right now. Check your internet connection, or try again in a few minutes.';

async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api${path}`, {
      method, credentials: CREDENTIALS,
      headers: { 'X-RDMS': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, UNREACHABLE); // offline, or the server did not answer at all
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // A session that expired or was ended by the Office of Research sends the user back to sign in.
    if (res.status === 401 && snapshot.user) set({ user: null, institution: null, db: EMPTY });
    // Refused although this tab's menus allow it: someone may have signed in as another person in another tab of this
    // browser. Check the sign-in now, so the tab follows it instead of showing "Forbidden" under the old menus.
    if (res.status === 403 && snapshot.user) void refreshQuietly(0);
    const message = (data as { error?: string } | null)?.error;
    // No JSON error from UniRise: the request never reached it (a hosting error page, or the server is down or restarting).
    throw new ApiError(res.status, message ?? (data === null || res.status >= 502 ? UNREACHABLE : 'Something went wrong. Try again.'), (data as { code?: string } | null)?.code);
  }
  return (data ?? {}) as T;
}
export const adminApi = api;

/** One table of a PDF report: cells already formatted as shown on screen (₹, dates). */
export interface PdfSection { heading?: string; note?: string; header: string[]; rows: (string | number)[][]; total?: (string | number)[]; numeric?: boolean[] }

/** Downloads a report as a PDF laid out by the server (letterhead, page numbers) (2026-12-01). Throws with the message to show. */
export async function downloadPdf(title: string, subtitle: string, sections: PdfSection[], notes: string[] = []) {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/pdf/report`, {
      method: 'POST', credentials: CREDENTIALS, headers: { 'X-RDMS': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, subtitle, sections, notes }),
    });
  } catch {
    throw new ApiError(0, UNREACHABLE);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? (res.status >= 502 ? UNREACHABLE : 'The PDF could not be made. Try again.'));
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = `${title.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Each CSV export is recorded in the institution's audit log (2026-11-24); never blocks or fails the download. */
export const reportExport = (name: string, rows: number) => { if (snapshot.user) api('POST', '/audit/export', { name, rows }).catch(() => {}); };

// ---------- session ----------

/** Re-reads the institution's data (after an Office of Research action changed it). */
export const reloadData = () => loadData();
async function loadData() {
  if (snapshot.user) set({ db: await api<DB>('GET', '/data') });
  else set({ db: EMPTY });
}

/** Sets the user only together with their data, so no screen ever renders a signed-in user without it. */
async function enter(s: { user: User; institution: Institution | null }) {
  const db = await api<DB>('GET', '/data');
  set({ user: s.user, institution: s.institution, db });
}

/**
 * Keeps an open tab up to date with what others do: an approval by the Office of Research shows on the faculty
 * member's screen, and a new submission in the Office's queue, without reloading the page. Refreshes when the tab
 * comes back into view, when moving to another page (at most every 5 seconds) and every minute while visible.
 * Nothing re-renders unless the data actually changed.
 */
let lastData = '';
let lastRefresh = 0;
async function refreshQuietly(minGapMs: number) {
  if (!snapshot.user || document.visibilityState !== 'visible' || Date.now() - lastRefresh < minGapMs) return;
  lastRefresh = Date.now();
  try {
    // Every tab of a browser shares one sign-in cookie. If someone signed in as another person in another tab, this
    // tab follows that sign-in completely (menus and data together) instead of showing one person's menus with
    // another person's data.
    const ses = await fetch(`${API_BASE}/api/session`, { credentials: CREDENTIALS, headers: { 'X-RDMS': '1' } });
    if (ses.status === 401) { set({ user: null, institution: null, db: EMPTY }); return; }
    if (!ses.ok) return;
    const now = (await ses.json()) as SessionBody;
    const was = snapshot.user;
    if (was && (now.user.id !== was.id || now.user.role !== was.role || now.user.institutionId !== was.institutionId)) {
      lastData = '';
      await enter(now);
      window.location.hash = '#/';
      return;
    }
    const res = await fetch(`${API_BASE}/api/data`, { credentials: CREDENTIALS, headers: { 'X-RDMS': '1' } });
    if (res.status === 401) { set({ user: null, institution: null, db: EMPTY }); return; }
    if (!res.ok) return;
    const text = await res.text();
    if (text !== lastData) { lastData = text; set({ db: JSON.parse(text) as DB }); }
    window.dispatchEvent(new Event('rdms:approvals'));
  } catch { /* offline for a moment: the next refresh catches up */ }
}
if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => void refreshQuietly(2_000));
  window.addEventListener('focus', () => void refreshQuietly(2_000));
  window.addEventListener('hashchange', () => void refreshQuietly(5_000));
  setInterval(() => void refreshQuietly(55_000), 60_000);
}

/** Called once on start: restores the session from the HttpOnly cookie, if any. */
export async function bootstrap() {
  try {
    await enter(await api<{ user: User; institution: Institution | null }>('GET', '/session'));
  } catch { set({ user: null, institution: null, db: EMPTY }); }
  set({ ready: true });
}

type SessionBody = { user: User; institution: Institution | null };
/** The password was right, and the account uses two-step sign-in: 'verify' asks for a code, 'setup' sets up the app first. */
export interface TwoStepNeeded { twoStep: 'verify' | 'setup'; email: string }

/** University single sign-on (2026-12-01): which providers this server offers, and the way out to one. */
export const ssoProviders = () => api<{ google: boolean; microsoft: boolean }>('GET', '/sso/providers');
export const ssoStart = (provider: 'google' | 'microsoft', email: string) => {
  location.href = `${API_BASE}/api/sso/${provider}/start${email.trim() ? `?email=${encodeURIComponent(email.trim())}` : ''}`;
};
export interface SsoSettings { available: { google: boolean; microsoft: boolean }; google: { on: boolean; domains: string[] }; microsoft: { on: boolean; tenantId: string }; redirectUris: { google: string; microsoft: string } }
export const ssoSettings = {
  get: () => api<SsoSettings>('GET', '/office/sso'),
  save: (s: { google: { on: boolean; domains: string[] }; microsoft: { on: boolean; tenantId: string } }) => api<{ ok: boolean }>('PUT', '/office/sso', s),
};

/** null when signed in; a message when refused; or the second step still to do (2026-11-24). */
async function signInWith(path: string, email: string, password: string): Promise<string | null | TwoStepNeeded> {
  try {
    const r = await api<SessionBody & Partial<TwoStepNeeded>>('POST', path, { email, password });
    if (r.twoStep) return { twoStep: r.twoStep, email: r.email ?? email };
    await enter(r);
    return null;
  } catch (e) { return (e as Error).message; }
}
export const login = (email: string, password: string) => signInWith('/login', email, password);

/** The second step of signing in: a code from the authenticator app, or a recovery code. */
export async function twoStepVerify(code: string): Promise<string | null> {
  try { await enter(await api<SessionBody>('POST', '/login/2fa', { code })); return null; } catch (e) { return (e as Error).message; }
}
/** First sign-in where two-step is required: the app's secret, and the otpauth link for the QR code. */
export const twoStepSetupAtSignIn = () => api<{ secret: string; uri: string }>('POST', '/login/2fa/setup');
/** Confirms the app with its first code. The session starts; the recovery codes are shown before entering UniRise. */
export const twoStepEnableAtSignIn = (code: string) => api<SessionBody & { recoveryCodes: string[] }>('POST', '/login/2fa/enable', { code });
export const finishSignIn = (s: SessionBody) => enter(s);

/** Two-step sign-in from the Account page. */
export const accountTwoStep = {
  state: () => api<{ enabled: boolean; required: boolean; recoveryCodesLeft: number }>('GET', '/account/2fa'),
  setup: () => api<{ secret: string; uri: string }>('POST', '/account/2fa/setup'),
  enable: (code: string) => api<{ recoveryCodes: string[] }>('POST', '/account/2fa/enable', { code }),
  disable: (code: string) => api<{ ok: boolean }>('POST', '/account/2fa/disable', { code }),
  newRecoveryCodes: (code: string) => api<{ recoveryCodes: string[] }>('POST', '/account/2fa/recovery-codes', { code }),
};

/** The person's signed-in browsers. */
export interface SignedInDevice { id: string; signedInAt: string; lastActiveAt: string | null; browser: string | null; ip: string | null; current: boolean }
export const signedInDevices = {
  list: () => api<SignedInDevice[]>('GET', '/account/sessions'),
  endOthers: () => api<{ ok: boolean }>('POST', '/account/sessions/end-others', {}),
  end: (id: string) => api<{ ok: boolean }>('POST', `/account/sessions/${encodeURIComponent(id)}/end`, {}),
};

export async function logout() {
  try { await api('POST', '/logout'); } finally { set({ user: null, institution: null, db: EMPTY }); }
}

export async function changePassword(current: string, next: string): Promise<string | null> {
  try {
    await api('POST', '/account/password', { current, next });
    await enter(await api<{ user: User; institution: Institution | null }>('GET', '/session')); // clears "must change password"
    return null;
  } catch (e) { return (e as Error).message; }
}

/** The Office of Research's own sending address (UniRise sends no email of its own; none verified means no email). */
export interface MailSender { available: boolean; address?: string; name?: string; domain?: string; status?: 'pending' | 'verified' | 'failed'; dns?: { type: string; name: string; value: string }[]; checkedAt?: string }
export const mailSender = {
  get: () => api<MailSender>('GET', '/office/mail-sender'),
  set: (address: string, name: string) => api<MailSender>('PUT', '/office/mail-sender', { address, name }),
  check: () => api<MailSender>('POST', '/office/mail-sender/check'),
  remove: () => api<{ ok: boolean }>('DELETE', '/office/mail-sender'),
};

/** Links to other systems (2026-12-01): the Office's integration keys and webhook. */
export interface IntegrationKey { id: string; name: string; scope: 'full' | 'read' | 'sync'; createdAt: string; createdBy: string; lastUsedAt: string | null }
export interface WebhookDelivery { id: string; event: string; attempt: number; statusCode: number | null; error: string | null; at: string }
export interface Integrations { keys: IntegrationKey[]; webhook: { url: string; events: string[]; enabled: boolean } | null; deliveries: WebhookDelivery[]; events: string[] }
export const integrations = {
  get: () => api<Integrations>('GET', '/office/integrations'),
  newKey: (name: string, scope: 'read' | 'sync') => api<{ id: string; key: string }>('POST', '/office/integrations/keys', { name, scope }),
  revokeKey: (id: string) => api<{ ok: boolean }>('POST', `/office/integrations/keys/${id}/revoke`),
  saveWebhook: (url: string, events: string[], enabled: boolean, newSecret = false) => api<{ ok: boolean; secret?: string }>('PUT', '/office/integrations/webhook', { url, events, enabled, newSecret }),
  removeWebhook: () => api<{ ok: boolean }>('DELETE', '/office/integrations/webhook'),
  testWebhook: () => api<{ delivered: boolean; statusCode: number | null }>('POST', '/office/integrations/webhook/test'),
};

/** What an emailed password link is for and whose it is; throws (with the message to show) if it no longer works. */
export const checkPasswordLink = (token: string) =>
  api<{ purpose: 'invite' | 'reset'; email: string; name: string; institution: string }>('POST', '/password/check', { token });

/** Sets the password from an emailed link, then signs in with it. Returns an error message, or null. */
export async function setPasswordFromLink(token: string, password: string): Promise<string | null | TwoStepNeeded> {
  try {
    const r = await api<{ email: string }>('POST', '/password/set', { token, password });
    return await login(r.email, password);
  } catch (e) { return (e as Error).message; }
}

/** Public "Talk to Our Team" enquiry from an institution. */
export const sendEnquiry = (e: Record<string, string>) => api('POST', '/enquiries', e);

// ---------- institution data ----------

/** Records this user may see (the server has already narrowed them). */
export function visible<K extends EntityKind>(kind: K): DB[K] { return snapshot.db[kind]; }

const mutate = async <T = null>(method: string, path: string, body?: unknown) => {
  const r = await api<{ result: T }>(method, path, body);
  await loadData();
  return r.result;
};

/** `note` is the faculty member's reply to the Office of Research, sent with a (re)submission. */
export const saveRecord = (kind: EntityKind, record: AnyRecord, submit: boolean, note = '') => mutate<string>('POST', `/records/${kind}`, { record: { ...record, note }, submit });
export const deleteRecord = (kind: EntityKind, id: string) => mutate('DELETE', `/records/${kind}/${encodeURIComponent(id)}`);
/** Office of Research: official details or deactivation of a faculty profile. */
export const saveFaculty = (f: Faculty) => mutate('PUT', `/faculty/${encodeURIComponent(f.id)}`, f);
export const saveSettings = (s: Settings) => mutate('PUT', '/settings', s);
export const addNotice = (title: string, body: string) => mutate('POST', '/notices', { title, body });
export const deleteNotice = (id: string) => mutate('DELETE', `/notices/${encodeURIComponent(id)}`);
/** A faculty member's proposed profile update; it changes nothing until the Office of Research approves it. */
export const proposeProfileChange = (biodata: Biodata, contact: Pick<Faculty, 'email' | 'phone' | 'orcid' | 'scopusId'>, submit: boolean) => mutate<string>('POST', '/profile-changes', { biodata, contact, submit });

export function emptyBase(facultyId: string) {
  return { id: '', facultyId, status: 'Draft' as const, createdAt: '', updatedAt: '', history: [] };
}
