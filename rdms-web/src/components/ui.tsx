import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { FileRef, Status } from '../lib/types';
import { fileUrl, uploadFile } from '../lib/store';
import type { Uploaded } from '../lib/store';
import { STATUS_LABEL, isAutoVerified, isResubmission } from '../lib/types';
import type { HistoryItem } from '../lib/types';
import { downloadCsv } from '../lib/csv';

/** The page heading, with an optional one-line description of what the page is for. */
export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  useEffect(() => { if (typeof children === 'string') document.title = `${children} · UniRise`; }, [children]);
  return (
    <header className="page-head">
      <h1 className="page-title">{children}</h1>
      {sub && <p className="page-sub">{sub}</p>}
    </header>
  );
}

export function Panel({ title, children, size, boxed, actions }: { title?: ReactNode; children: ReactNode; size?: 'wide' | 'full'; boxed?: boolean; actions?: ReactNode }) {
  return (
    <section className={`panel ${size ?? ''}`}>
      {(title || actions) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {title ? <h2 className={`panel-title ${boxed ? 'boxed' : ''}`}>{title}</h2> : <span />}
          {actions && <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, required, hint, error, className, children }: { label: string; required?: boolean; hint?: string; error?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`field ${className ?? ''}`}>
      <label>{label}{required && <span className="req"> *</span>}</label>
      {children}
      {hint && <span className="hint">{hint}</span>}
      {error && <span className="err" role="alert">{error}</span>}
    </div>
  );
}

type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> & { value: string | number; onChange: (v: string) => void };
export function Input({ value, onChange, ...rest }: InputProps) {
  return <input type="text" {...rest} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}
export function NumberInput({ value, onChange, ...rest }: Omit<InputProps, 'value' | 'onChange'> & { value: number; onChange: (v: number) => void }) {
  return <input type="number" {...rest} value={Number.isFinite(value) ? value : ''} onChange={(e) => onChange(e.target.value === '' ? 0 : Number(e.target.value))} />;
}
export function TextArea({ value, onChange, ...rest }: Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void }) {
  return <textarea {...rest} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}
export function Select({ value, onChange, options, placeholder, ...rest }: Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value'> & {
  value: string; onChange: (v: string) => void; options: readonly (string | { value: string; label: string; group?: string })[]; placeholder?: string;
}) {
  const opt = (o: string | { value: string; label: string }) => typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>;
  // Options with a group (for example departments under their school) are shown under that heading.
  const groups: { name: string; items: typeof options[number][] }[] = [];
  for (const o of options) {
    const g = typeof o === 'string' ? '' : o.group ?? '';
    if (groups.length && groups[groups.length - 1].name === g) groups[groups.length - 1].items.push(o); else groups.push({ name: g, items: [o] });
  }
  return (
    <select {...rest} value={value} onChange={(e) => onChange(e.target.value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {groups.map((g, i) => g.name ? <optgroup key={g.name + i} label={g.name}>{g.items.map(opt)}</optgroup> : g.items.map(opt))}
    </select>
  );
}
export function YesNo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return <select value={value ? 'Yes' : 'No'} onChange={(e) => onChange(e.target.value === 'Yes')}><option>No</option><option>Yes</option></select>;
}
/**
 * A file field. Where the API offers uploads (A1b), the file goes to the private bucket and the name becomes a link;
 * elsewhere (the prototype server) only the file name is kept, as before. Documents, images and ZIP files up to 10 MB.
 */
/** The file kinds every upload field accepts (the API allows the same; programs and web pages are refused). */
/** Photographs, as on an award: shown as pictures. */
export const PHOTO_TYPES = '.jpg,.jpeg,.png,.webp';
export const FILE_TYPES = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.rtf,.txt,.csv,.jpg,.jpeg,.png,.gif,.webp,.heic,.tif,.tiff,.zip';
export function FileName({ value, onChange, accept = FILE_TYPES, file, onFile, onDone, imagesOnly = false }: {
  value: string; onChange: (v: string) => void; accept?: string;
  /** Photographs only: JPEG, PNG or WebP. */ imagesOnly?: boolean;
  /** The stored file for this field, if any. */ file?: FileRef;
  /** Called with the stored file once uploaded, null when removed or when only the name is kept. */ onFile?: (f: Uploaded | null) => void;
  /** For lists of files: called once a file is in (stored, or named only where uploads are off); not on failure. */ onDone?: (name: string, f: Uploaded | null) => void;
}) {
  const [state, setState] = useState<'idle' | 'uploading' | 'error'>('idle');
  const [error, setError] = useState('');
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <input type="file" accept={imagesOnly ? PHOTO_TYPES : accept} disabled={state === 'uploading'} onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        if (f.size > 10 * 1024 * 1024) { setError('The file must be 10 MB or smaller.'); setState('error'); e.target.value = ''; return; }
        if (imagesOnly && !PHOTO_TYPES.split(',').includes('.' + (f.name.split('.').pop() ?? '').toLowerCase())) { setError('Choose a photo: a JPEG, PNG or WebP image.'); setState('error'); e.target.value = ''; return; }
        if (!FILE_TYPES.split(',').includes('.' + (f.name.split('.').pop() ?? '').toLowerCase())) { setError('This kind of file cannot be uploaded. Use a document (PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV), an image or a ZIP file.'); setState('error'); e.target.value = ''; return; }
        setError(''); onChange(f.name);
        if (!onFile && !onDone) return;
        setState('uploading');
        try { const up = await uploadFile(f); onFile?.(up); onDone?.(f.name, up); setState('idle'); if (onDone) e.target.value = ''; } catch (err) {
          onChange(''); onFile?.(null); setError((err as Error).message); setState('error'); e.target.value = '';
        }
      }} />
      {state === 'uploading' && <span className="muted"><span className="spinner" aria-hidden /> Uploading…</span>}
      {value && state !== 'uploading' && (
        <span className="badge neutral" title={file ? 'Stored securely; opens in a new tab' : 'Only the file name is stored here'}>
          📎 {file ? <a href={fileUrl(file.key)} target="_blank" rel="noreferrer">{value}</a> : value}
          <button className="link-btn" type="button" onClick={() => { onChange(''); onFile?.(null); }} aria-label="Remove file">×</button>
        </span>
      )}
      {error && <span className="err" role="alert">{error}</span>}
    </div>
  );
}

/** A record's status. Pass the history to show a corrected entry that was sent back in as "Resubmitted". */
export function StatusBadge({ status, history }: { status: Status; history?: HistoryItem[] }) {
  const resubmitted = !!history && status === 'Submitted' && isResubmission(history);
  const icon = resubmitted ? '↻' : { Approved: '✓', Submitted: '⏳', UnderReview: '◔', Draft: '✎', Rework: '↺', Rejected: '✕' }[status];
  const verified = isAutoVerified({ status, history }); // accepted by its Crossref / OpenAlex check, without the Office
  return <span className={`badge ${status}${resubmitted ? ' resub' : ''}`} title={verified ? 'Verified automatically against Crossref and OpenAlex' : undefined}><span aria-hidden>{icon}</span>{resubmitted ? 'Resubmitted' : verified ? 'Verified' : STATUS_LABEL[status]}</span>;
}

export function Alert({ kind = 'info', children }: { kind?: 'info' | 'error' | 'success'; children: ReactNode }) {
  return <div className={`alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} className={value === t.id ? 'on' : ''} onClick={() => onChange(t.id)} type="button">{t.label}</button>
      ))}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" tabIndex={-1} ref={ref}>
        <div className="modal-head"><span>{title}</span><button onClick={onClose} aria-label="Close">×</button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

// ---------- data table ----------

export interface Column<T> {
  key: string;
  label: string;
  render?: (row: T) => ReactNode;
  value?: (row: T) => string | number; // used for sorting and CSV
  num?: boolean;
  className?: string;
}

export function DataTable<T>({ rows, columns, pageSize = 15, exportName, onRowClick, empty = 'No records found.', footer, rowKey }: {
  rows: T[]; columns: Column<T>[]; pageSize?: number; exportName?: string; onRowClick?: (row: T) => void; empty?: string;
  footer?: ReactNode; rowKey: (row: T) => string;
}) {
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const valueOf = useCallback((c: Column<T>, r: T) => (c.value ? c.value(r) : String((r as Record<string, unknown>)[c.key] ?? '')), []);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const c = columns.find((x) => x.key === sort.key);
    if (!c) return rows;
    return [...rows].sort((a, b) => {
      const va = valueOf(c, a), vb = valueOf(c, b);
      return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * sort.dir;
    });
  }, [rows, sort, columns, valueOf]);
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  useEffect(() => { if (page >= pages) setPage(0); }, [pages, page]);
  const shown = sorted.slice(page * pageSize, page * pageSize + pageSize);

  const exportCsv = () => downloadCsv(exportName ?? 'export', columns.map((c) => c.label), sorted.map((r) => columns.map((c) => valueOf(c, r))));

  return (
    <div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={`sortable ${c.num ? 'num' : ''}`} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                  onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: c.num ? -1 : 1 }))}>
                  {c.label}{sort?.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} style={onRowClick ? { cursor: 'pointer' } : undefined}>
                {columns.map((c) => <td key={c.key} className={`${c.num ? 'num' : ''} ${c.className ?? ''}`}>{c.render ? c.render(r) : valueOf(c, r)}</td>)}
              </tr>
            ))}
          </tbody>
          {footer && <tfoot>{footer}</tfoot>}
        </table>
        {!rows.length && <div className="empty">{empty}</div>}
      </div>
      <div className="tbl-foot">
        <div>
          {exportName && <button className="btn sm" onClick={exportCsv} disabled={!rows.length}>Export</button>}
          <span className="muted" style={{ marginLeft: 8 }}>{rows.length} record{rows.length === 1 ? '' : 's'}</span>
        </div>
        {pages > 1 && (
          <div className="pager" aria-label="Pages">
            <button onClick={() => setPage(0)} disabled={page === 0} aria-label="First page">«</button>
            {Array.from({ length: pages }, (_, i) => i).filter((i) => Math.abs(i - page) < 4 || i === pages - 1 || i === 0).map((i, idx, arr) => (
              <span key={i}>
                {idx > 0 && i - arr[idx - 1] > 1 && '…'}
                <button className={i === page ? 'on' : ''} onClick={() => setPage(i)} aria-current={i === page}>{i + 1}</button>
              </span>
            ))}
            <button onClick={() => setPage(pages - 1)} disabled={page === pages - 1} aria-label="Last page">»</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- toast ----------

const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 3200); return () => clearTimeout(t); }, [msg]);
  return <ToastCtx.Provider value={setMsg}>{children}{msg && <div className="toast" role="status">{msg}</div>}</ToastCtx.Provider>;
}
export const useToast = () => useContext(ToastCtx);

/** Progress bar coloured by attainment, always paired with the number. */
export function Attainment({ value, target }: { value: number; target: number }) {
  const p = target ? Math.min(100, Math.round((value / target) * 100)) : 0;
  const cls = p >= 100 ? 'good' : p >= 50 ? 'mid' : 'low';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <div className="bar-track" style={{ flex: 1 }} role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}><div className={`bar-fill ${cls}`} style={{ width: `${p}%` }} /></div>
      <span style={{ minWidth: 34, textAlign: 'right' }}>{p}%</span>
    </div>
  );
}
