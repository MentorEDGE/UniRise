import { fmtDate, grantProgress } from '../lib/analytics';
import type { Grant } from '../lib/types';

/**
 * A multi-year grant at a glance: how far through its term it is (from the sanction date and duration) and how much of
 * the sanctioned money has been received. Only for Ongoing and Completed grants; `compact` is the one-line list form.
 */
export function GrantProgressBar({ g, compact = false }: { g: Grant; compact?: boolean }) {
  const p = grantProgress(g);
  if (!p) return null;
  const label = g.outcome === 'Completed' ? 'Completed' : p.overdue ? 'Term ended' : `Year ${Math.min(Math.floor(p.monthsDone / 12) + 1, Math.ceil(p.months / 12))} of ${Math.ceil(p.months / 12)}`;
  if (compact) {
    return (
      <span className="gp-compact" title={`${p.monthsDone} of ${p.months} months · ${p.fundsPct}% of funds received`}>
        <span className="bar-track"><span className={`bar-fill ${g.outcome === 'Completed' ? 'good' : p.overdue ? 'mid' : ''}`} style={{ width: `${p.timePct}%`, display: 'block' }} /></span>
        <small>{p.timePct}%</small>
      </span>
    );
  }
  return (
    <div className="gp" role="group" aria-label="Grant progress">
      <div className="gp-row">
        <span className="gp-label">Term <b>{label}</b></span>
        <span className="bar-track" role="progressbar" aria-valuenow={p.timePct} aria-valuemin={0} aria-valuemax={100} aria-label="Time through the grant term">
          <span className={`bar-fill ${g.outcome === 'Completed' ? 'good' : p.overdue ? 'mid' : ''}`} style={{ width: `${p.timePct}%`, display: 'block' }} />
        </span>
        <span className="gp-num">{p.monthsDone} / {p.months} months</span>
      </div>
      <div className="gp-row">
        <span className="gp-label">Funds received</span>
        <span className="bar-track" role="progressbar" aria-valuenow={p.fundsPct} aria-valuemin={0} aria-valuemax={100} aria-label="Share of sanctioned funds received">
          <span className="bar-fill good" style={{ width: `${p.fundsPct}%`, display: 'block' }} />
        </span>
        <span className="gp-num">{p.fundsPct}%</span>
      </div>
      <small className="muted">{fmtDate(p.start)} to {fmtDate(p.end)}{p.overdue ? ' · the term has ended; the Office of Research can mark it Completed' : ''}</small>
    </div>
  );
}
