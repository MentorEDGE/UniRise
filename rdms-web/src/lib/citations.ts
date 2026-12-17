import type { Publication } from './types';

/**
 * Citation metrics worked out from the publications recorded in UniRise (2026-12-16): each paper's citation count
 * comes from OpenAlex by its DOI, refreshed daily (Citations.java). Unlike a Google Scholar profile, only papers the
 * institution has accepted count, and nobody types the numbers in.
 */
export interface CitationMetrics { citations: number; hIndex: number; i10Index: number; counted: number; papers: number; updatedAt: string }

export function citationMetrics(pubs: Pick<Publication, 'citedBy' | 'citedAt'>[]): CitationMetrics {
  const counts = pubs.filter((p) => typeof p.citedBy === 'number').map((p) => p.citedBy as number).sort((a, z) => z - a);
  let h = 0;
  while (h < counts.length && counts[h] >= h + 1) h++;
  const at = pubs.map((p) => p.citedAt ?? '').filter(Boolean).sort();
  return { citations: counts.reduce((s, n) => s + n, 0), hIndex: h, i10Index: counts.filter((n) => n >= 10).length, counted: counts.length, papers: pubs.length, updatedAt: at[at.length - 1] ?? '' };
}
