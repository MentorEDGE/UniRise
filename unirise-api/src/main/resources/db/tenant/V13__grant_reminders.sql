-- Grant end reminders (2026-12-15): one row per reminder sent, so each one goes out once even with several API servers.
-- The end date is part of the key: if the Office corrects the sanction date or the duration, the new date is reminded again.
CREATE TABLE grant_reminder (
  record_id TEXT NOT NULL REFERENCES record(id) ON DELETE CASCADE,
  stage     TEXT NOT NULL CHECK (stage IN ('soon', 'ended')),
  end_date  DATE NOT NULL,
  sent_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, stage, end_date)
);
