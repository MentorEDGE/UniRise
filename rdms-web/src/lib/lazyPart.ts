import { lazy } from 'react';
import type { ComponentType } from 'react';

const RELOADED_AT = 'unirise-reloaded-for-new-version';

/**
 * A part of a page loaded on first use (the maps). Found 2026-12-04: after a new version is published, a tab still
 * running the old one asks for the old file of that part, which is gone, and the page showed "This page could not be
 * shown" until the person reloaded. Now the tab reloads itself once to pick up the new version. At most once a minute,
 * so a part that is really broken still shows the error instead of reloading forever.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same constraint React's lazy() uses
export function lazyPart<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() => load().catch((e: unknown) => {
    let last = 0;
    try { last = Number(sessionStorage.getItem(RELOADED_AT)) || 0; } catch { /* storage blocked: fall through to one reload */ }
    if (Date.now() - last > 60_000) {
      try { sessionStorage.setItem(RELOADED_AT, String(Date.now())); } catch { /* reload anyway */ }
      window.location.reload();
      return new Promise<{ default: T }>(() => {}); // the page is reloading; never settle
    }
    throw e;
  }));
}
