-- Automatic checks of publications against Crossref and OpenAlex (2026-12-14): the latest result per publication.
-- fingerprint = what the check was made on, so a later change to the entry marks the check out of date.
CREATE TABLE publication_check (
    record_id   text PRIMARY KEY REFERENCES record(id) ON DELETE CASCADE,
    doi         text NOT NULL DEFAULT '',
    status      text NOT NULL CHECK (status IN ('Verified', 'Review', 'NotFound', 'Unchecked')),
    checks      jsonb NOT NULL DEFAULT '[]',
    found       jsonb,
    fingerprint text NOT NULL,
    checked_at  timestamptz NOT NULL DEFAULT now()
);
