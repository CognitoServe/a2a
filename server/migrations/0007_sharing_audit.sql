-- 0007: session owners, sharing levels and the security audit log (D-037 §4 and §9, step 7e).

-- The user whose reporter first reported a session. Fixed: another user's events for it are refused, so nobody
-- can put their name on, add events to, or change the visibility of someone else's session. Sessions without a
-- row (development data) have no owner.
CREATE TABLE session_owners (
  team_id     uuid NOT NULL REFERENCES teams,
  session_ref text NOT NULL CHECK (session_ref ~ '^[0-9a-f]{64}$'),
  user_id     uuid NOT NULL REFERENCES users,
  PRIMARY KEY (team_id, session_ref)
);
-- Backfill from enrolled reporters. Row-level security applies to this role too, so name every team first.
SELECT set_config('a2a.team_ids', (SELECT '{' || string_agg(team_id::text, ',') || '}' FROM teams), true);
INSERT INTO session_owners (team_id, session_ref, user_id)
  SELECT s.team_id, s.session_ref, c.user_id FROM session_reporters s
  JOIN reporter_credentials c ON c.team_id = s.team_id AND c.reporter_id = s.reporter_id;
ALTER TABLE session_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_owners FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON session_owners USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));

-- What a member shares with each of their teams (D-010). "Full detail" is not selectable: no such data is
-- defined, and choosing it now would consent to something unknown.
ALTER TABLE memberships ADD COLUMN sharing text NOT NULL DEFAULT 'status_only' CHECK (sharing IN ('nothing', 'status_only'));

-- Security actions: who, what, on which ID, when. Never a secret, login name, address or request body. No foreign
-- keys, so entries outlive what they mention. Not readable through the API. Kept for one year.
CREATE TABLE audit_log (
  audit_id      bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  action        text        NOT NULL CHECK (action ~ '^[a-z_]{1,40}$'),
  target_id     uuid
);
CREATE INDEX audit_log_at_idx ON audit_log (at);
