-- Research topic and UN Sustainable Development Goals of each paper (2026-12-17), from the same daily OpenAlex request:
-- the paper's main topic with its subfield, field and domain (OpenAlex's classification), and the goals OpenAlex maps
-- the paper to. Used to group faculty by topic and to count publications per goal (THE Impact Rankings, NAAC).
ALTER TABLE publication_citation
  ADD COLUMN topic TEXT CHECK (length(topic) <= 200),
  ADD COLUMN subfield TEXT CHECK (length(subfield) <= 200),
  ADD COLUMN field TEXT CHECK (length(field) <= 200),
  ADD COLUMN domain TEXT CHECK (length(domain) <= 200),
  ADD COLUMN sdgs SMALLINT[] NOT NULL DEFAULT '{}' CHECK (sdgs <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17]::SMALLINT[]);
