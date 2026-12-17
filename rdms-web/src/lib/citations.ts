import type { OaStatus, PaperTopic, Publication } from './types';

/**
 * Citation metrics worked out from the publications recorded in UniRise (2026-12-16): each paper's citation count
 * comes from OpenAlex by its DOI, refreshed daily (Citations.java). Unlike a Google Scholar profile, only papers the
 * institution has accepted count, and nobody types the numbers in.
 * Since 2026-12-17 also the impact OpenAlex works out for each paper (field-weighted impact, top 1% / 10% of its field
 * and year), citations per year, and open access, from the same request.
 */
export interface CitationMetrics {
  citations: number; hIndex: number; i10Index: number; counted: number; papers: number; updatedAt: string;
  /** Mean field-weighted citation impact over the papers OpenAlex has one for (null when none). */
  meanFwci: number | null; fwciPapers: number;
  /** Papers in the top 10% of their field and year (top 1% included), and in the top 1%. */
  top10: number; top1: number;
  /** Citations per year over the last ten years, oldest first, summed over the papers. */
  byYear: { year: number; citations: number }[];
  /** Papers OpenAlex found a free full text for, of those whose access it knows. */
  openAccess: number; oaKnown: number;
}

type Cited = Pick<Publication, 'citedBy' | 'citedAt' | 'fwci' | 'citedTop' | 'citesByYear' | 'oaStatus'>;

export function citationMetrics(pubs: Cited[], thisYear = new Date().getFullYear()): CitationMetrics {
  const counts = pubs.filter((p) => typeof p.citedBy === 'number').map((p) => p.citedBy as number).sort((a, z) => z - a);
  let h = 0;
  while (h < counts.length && counts[h] >= h + 1) h++;
  const at = pubs.map((p) => p.citedAt ?? '').filter(Boolean).sort();
  const fwcis = pubs.map((p) => p.fwci).filter((n): n is number => typeof n === 'number');
  const years = new Map<number, number>();
  for (let y = thisYear - 9; y <= thisYear; y++) years.set(y, 0);
  for (const p of pubs) for (const [y, n] of Object.entries(p.citesByYear ?? {})) if (years.has(Number(y))) years.set(Number(y), years.get(Number(y))! + n);
  const oa = pubs.filter((p) => p.oaStatus);
  const anyYear = [...years.values()].some((n) => n > 0);
  return {
    citations: counts.reduce((s, n) => s + n, 0), hIndex: h, i10Index: counts.filter((n) => n >= 10).length, counted: counts.length, papers: pubs.length, updatedAt: at[at.length - 1] ?? '',
    meanFwci: fwcis.length ? Math.round((fwcis.reduce((s, n) => s + n, 0) / fwcis.length) * 100) / 100 : null, fwciPapers: fwcis.length,
    top10: pubs.filter((p) => p.citedTop === 1 || p.citedTop === 10).length, top1: pubs.filter((p) => p.citedTop === 1).length,
    byYear: anyYear ? [...years].map(([year, citations]) => ({ year, citations })) : [],
    openAccess: oa.filter((p) => p.oaStatus !== 'closed').length, oaKnown: oa.length,
  };
}

/** How each open-access route reads on the page. */
export const OA_LABEL: Record<OaStatus, string> = {
  diamond: 'Open access (diamond: free to read and to publish)',
  gold: 'Open access (gold: in an open-access journal)',
  hybrid: 'Open access (hybrid: made open in a subscription journal)',
  bronze: 'Free to read on the publisher’s site (bronze)',
  green: 'Open access (green: a free copy in a repository)',
  closed: 'Not openly available',
};

/** One line for a paper's field-weighted impact, e.g. "2.46: 2.5 times the world average for its field". */
export function fwciText(n: number): string {
  const x = n.toFixed(2);
  if (n >= 1.05) return `${x}: ${n >= 10 ? Math.round(n) : n.toFixed(1)} times the world average for its field and year`;
  if (n > 0.95) return `${x}: about the world average for its field and year`;
  return `${x}: below the world average for its field and year (1.00)`;
}

/**
 * Research areas from the papers' OpenAlex topics (2026-12-17): each topic and field with how many papers it covers,
 * most papers first (ties by name).
 */
export function researchAreas(pubs: { topic?: PaperTopic }[]) {
  const topics = new Map<string, { name: string; field: string; papers: number }>();
  const fields = new Map<string, number>();
  for (const p of pubs) {
    if (!p.topic?.name) continue;
    const t = topics.get(p.topic.name) ?? { name: p.topic.name, field: p.topic.field ?? '', papers: 0 };
    t.papers++;
    topics.set(p.topic.name, t);
    if (p.topic.field) fields.set(p.topic.field, (fields.get(p.topic.field) ?? 0) + 1);
  }
  const order = <T extends { papers: number; name: string }>(a: T, z: T) => z.papers - a.papers || a.name.localeCompare(z.name);
  return {
    topics: [...topics.values()].sort(order),
    fields: [...fields].map(([name, papers]) => ({ name, papers })).sort(order),
    classified: pubs.filter((p) => p.topic?.name).length,
  };
}

/** How many papers OpenAlex maps to each UN Sustainable Development Goal, goal order. */
export function paperSdgCounts(pubs: { paperSdgs?: number[] }[]): { n: number; papers: number }[] {
  const by = new Map<number, number>();
  for (const p of pubs) for (const n of new Set(p.paperSdgs ?? [])) if (Number.isInteger(n) && n >= 1 && n <= 17) by.set(n, (by.get(n) ?? 0) + 1);
  return [...by].sort((a, z) => a[0] - z[0]).map(([n, papers]) => ({ n, papers }));
}

/** A topic on one line: "Neural Networks and Applications (Artificial Intelligence, Computer Science)". */
export const topicText = (t: PaperTopic) => `${t.name}${t.subfield || t.field ? ` (${[t.subfield, t.field].filter(Boolean).join(', ')})` : ''}`;
