-- Citation counts of publications (2026-12-16), refreshed daily from OpenAlex by the paper's DOI (only the DOI is sent).
-- Faculty citation totals, h-index and i10-index are worked out from these, over the papers recorded in UniRise.
CREATE TABLE publication_citation (
  record_id  TEXT PRIMARY KEY REFERENCES record(id) ON DELETE CASCADE,
  doi        TEXT NOT NULL,
  cited_by   INT NOT NULL CHECK (cited_by >= 0),
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
