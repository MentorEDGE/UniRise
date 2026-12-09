import { useState } from 'react';
import { fileUrl } from '../lib/store';
import type { AnyRecord } from '../lib/types';

/**
 * The photos on a record (an award's "photos" field), as thumbnails that open full size. A photo that is not stored
 * here (uploads off, or demo data) shows as a named tile. `onRemove` makes it editable.
 */
export function PhotoStrip({ r, names, onRemove }: { r: AnyRecord; names: string[]; onRemove?: (name: string, i: number) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!names.length) return onRemove ? <p className="note">No photos yet.</p> : <span className="muted">None</span>;
  const stored = (n: string) => r.attachments?.find((a) => a.field === 'photos' && a.name === n);
  return (
    <>
      <ul className="photo-strip">
        {names.map((n, i) => {
          const f = stored(n);
          return (
            <li key={`${n}-${i}`}>
              {f ? (
                <button type="button" className="photo-thumb" onClick={() => setOpen(fileUrl(f.key))} aria-label={`Open photo ${n}`}>
                  <img src={fileUrl(f.key)} alt={n} loading="lazy" />
                </button>
              ) : (
                <span className="photo-thumb placeholder" title="Only the file name is stored here"><span aria-hidden>📷</span></span>
              )}
              <small title={n}>{n}</small>
              {onRemove && <button type="button" className="link-btn" onClick={() => onRemove(n, i)}>Remove</button>}
            </li>
          );
        })}
      </ul>
      {open && (
        <div className="photo-view" role="dialog" aria-label="Photo" onClick={() => setOpen(null)}>
          <img src={open} alt="" />
          <button type="button" className="btn secondary sm" onClick={() => setOpen(null)}>Close</button>
        </div>
      )}
    </>
  );
}
