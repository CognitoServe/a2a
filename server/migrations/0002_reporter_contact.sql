-- 0002: reporter contact (V1 checkpoint 3, D-033).
-- A reporter installation is identified by a random UUID it generates once; nothing else about the machine or
-- person is stored. `reporters.last_seen_at` is the server time of its latest heartbeat or delivery,
-- `session_reporters` the reporter that most recently delivered a session's events, and `contact_gaps` the
-- periods in which a reporter was silent for longer than the contact timeout (90 s).
CREATE TABLE reporters (
  reporter_id  uuid        PRIMARY KEY,
  last_seen_at timestamptz NOT NULL
);

CREATE TABLE session_reporters (
  session_ref text PRIMARY KEY CHECK (session_ref ~ '^[0-9a-f]{64}$'),
  reporter_id uuid NOT NULL
);

CREATE TABLE contact_gaps (
  reporter_id uuid        NOT NULL,
  lost_at     timestamptz NOT NULL,
  restored_at timestamptz NOT NULL,
  PRIMARY KEY (reporter_id, lost_at)
);
