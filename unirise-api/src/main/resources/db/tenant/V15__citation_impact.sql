-- Citation impact beside the citation count (2026-12-17), from the same daily OpenAlex request:
-- field-weighted citation impact (1.0 = world average for papers of the same field, year and type), the paper's citation
-- percentile within its field and year, citations per year (last ten years), and whether a free full text exists.
ALTER TABLE publication_citation
  ADD COLUMN fwci NUMERIC(10, 2) CHECK (fwci >= 0),
  ADD COLUMN percentile NUMERIC(7, 6) CHECK (percentile BETWEEN 0 AND 1),
  ADD COLUMN top_percent SMALLINT CHECK (top_percent IN (1, 10)),
  ADD COLUMN by_year JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN oa_status TEXT CHECK (oa_status IN ('diamond', 'gold', 'green', 'hybrid', 'bronze', 'closed')),
  ADD COLUMN oa_url TEXT CHECK (oa_url ~ '^https?://');
