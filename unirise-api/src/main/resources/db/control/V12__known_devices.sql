-- Security alert emails (2026-12-01): the browsers each account has signed in from, so a sign-in from a new one can be
-- emailed to the person. A browser is known by a random id in a long-lived cookie; only its hash is stored here.
CREATE TABLE known_device (
  institution_id BIGINT NOT NULL REFERENCES institution(id),
  app_user_id    BIGINT NOT NULL,
  device_hash    TEXT NOT NULL,
  user_agent     TEXT,
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (institution_id, app_user_id, device_hash)
);
