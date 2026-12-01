-- Links to other systems (2026-12-01).
-- Integration keys: the Office of Research creates named keys for its own systems (an HR or ERP system), each either
-- read-only ('read') or allowed to sync faculty ('sync'). The key made when the institution is provisioned is 'full'.
ALTER TABLE institution_credential ADD COLUMN name TEXT NOT NULL DEFAULT 'Service key';
ALTER TABLE institution_credential ADD COLUMN scope TEXT NOT NULL DEFAULT 'full' CHECK (scope IN ('full', 'read', 'sync'));
ALTER TABLE institution_credential ADD COLUMN created_by TEXT;
ALTER TABLE institution_credential ADD COLUMN last_used_at TIMESTAMPTZ;

-- Webhooks: UniRise tells the institution's system when an entry is submitted or decided. One address per institution;
-- every delivery is signed with the secret (HMAC-SHA256), which is shown to the Office once.
CREATE TABLE institution_webhook (
  institution_id BIGINT PRIMARY KEY REFERENCES institution(id),
  url            TEXT NOT NULL,
  secret         TEXT NOT NULL,
  events         JSONB NOT NULL DEFAULT '[]',
  enabled        BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The latest delivery attempts, for the Office to see what was sent and whether it arrived (the newest 200 are kept).
CREATE TABLE webhook_delivery (
  id             BIGSERIAL PRIMARY KEY,
  institution_id BIGINT NOT NULL REFERENCES institution(id),
  delivery_id    TEXT NOT NULL,
  event          TEXT NOT NULL,
  attempt        INT NOT NULL,
  status_code    INT,
  error          TEXT,
  at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX webhook_delivery_recent ON webhook_delivery(institution_id, id DESC);
