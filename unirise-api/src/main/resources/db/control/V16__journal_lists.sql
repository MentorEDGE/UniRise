-- Journal lists (2026-12-16) for confirming the indexing faculty report for a publication. Shared by every institution:
-- the platform operator loads the lists the indexes publish for free (Scopus source list, Web of Science Master Journal
-- List) and the automatic publication check looks the paper's ISSN up in them. One row per ISSN (print and electronic).
CREATE TABLE journal_list (
  source    TEXT PRIMARY KEY CHECK (source IN ('scopus', 'wos')),
  file_name TEXT NOT NULL,
  titles    INT NOT NULL,
  loaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE journal_list_entry (
  source TEXT NOT NULL REFERENCES journal_list(source) ON DELETE CASCADE,
  issn   CHAR(8) NOT NULL,
  title  TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'inactive', 'discontinued')),
  PRIMARY KEY (source, issn)
);
