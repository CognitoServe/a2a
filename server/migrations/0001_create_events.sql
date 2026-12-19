-- 0001: normalized event storage (Stage 2.2).
-- One row per event, holding exactly the six fields of normalized event schema v1 plus the server's own
-- receipt time. No raw payload, request metadata or reporter identity is stored.
CREATE TABLE events (
  event_id       uuid        PRIMARY KEY,
  schema_version smallint    NOT NULL CHECK (schema_version > 0),
  provider       text        NOT NULL,
  session_ref    text        NOT NULL CHECK (session_ref ~ '^[0-9a-f]{64}$'),
  event_type     text        NOT NULL,
  observed_at    timestamptz NOT NULL,
  received_at    timestamptz NOT NULL DEFAULT now()
);

-- Session timelines (later state engine and retention work read events by session and time).
CREATE INDEX events_session_observed_idx ON events (session_ref, observed_at);
