-- University single sign-on (2026-12-01): Google Workspace and Microsoft 365, switched on per institution by its Office of
-- Research and pinned to the institution's own Google domains or Microsoft tenant, so only its own accounts are accepted.
CREATE TABLE institution_sso (
  institution_id   BIGINT PRIMARY KEY REFERENCES institution(id),
  google_on        BOOLEAN NOT NULL DEFAULT false,
  google_domains   JSONB NOT NULL DEFAULT '[]',
  microsoft_on     BOOLEAN NOT NULL DEFAULT false,
  microsoft_tenant TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A sign-in in progress at Google or Microsoft: single use, 10 minutes. Only the hash of the state is stored.
CREATE TABLE sso_state (
  state_hash TEXT PRIMARY KEY,
  provider   TEXT NOT NULL,
  nonce      TEXT NOT NULL,
  verifier   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
