-- Research integrity (2026-12-17): accepted papers with a retraction, withdrawal, removal or expression of concern on
-- record, found daily by DOI in Crossref (which carries the Retraction Watch database) and cross-checked with OpenAlex.
-- Read only by Top-Level Management (GET /api/integrity); publication rows don't carry it, so the Office of Research and
-- faculty never see a flag. One row per flagged paper; a row goes when the notice is no longer on record.
CREATE TABLE publication_integrity (
  record_id          TEXT PRIMARY KEY REFERENCES record(id) ON DELETE CASCADE,
  doi                TEXT NOT NULL,
  notice             TEXT NOT NULL CHECK (notice ~ '^[a-z_]{3,40}$'),
  notice_doi         TEXT CHECK (length(notice_doi) <= 300),
  notice_date        DATE,
  source             TEXT NOT NULL CHECK (length(source) <= 60),
  openalex_retracted BOOLEAN NOT NULL DEFAULT false,
  first_seen         TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- When the papers were last checked, and how many: one row.
CREATE TABLE integrity_run (
  one        BOOLEAN PRIMARY KEY DEFAULT true CHECK (one),
  checked_at TIMESTAMPTZ NOT NULL,
  papers     INT NOT NULL CHECK (papers >= 0)
);
