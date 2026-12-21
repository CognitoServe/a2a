-- 0003: session index (V1 checkpoint 4, D-034).
-- One row per session holding the state the engine derives from its stored events, so listing sessions does
-- not read every event. It is a cache of `deriveSessionStates`: updated in the same transaction as the events,
-- rebuilt from the events whenever it disagrees with them (missing row, different event count, older engine
-- version), and never a source of truth. Lost contact is not stored: it depends on the current time.
CREATE TABLE session_index (
  session_ref      text        PRIMARY KEY CHECK (session_ref ~ '^[0-9a-f]{64}$'),
  provider         text        NOT NULL,
  status           text        NOT NULL CHECK (status IN ('working', 'needs_approval', 'your_turn', 'failed', 'ended')),
  status_since     timestamptz NOT NULL,
  first_event_at   timestamptz NOT NULL,
  last_event_at    timestamptz NOT NULL,
  last_received_at timestamptz NOT NULL,
  event_count      integer     NOT NULL CHECK (event_count > 0),
  start_missing    boolean     NOT NULL,
  engine_version   integer     NOT NULL
);

CREATE INDEX session_index_activity_idx ON session_index (last_event_at);
