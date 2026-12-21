-- 0004: teams and team isolation (D-037 step 7b).
-- Every stored row belongs to one team. Data stored before this migration belongs to the local team, the only
-- team of development mode. Each data table has a row-level security policy that shows and accepts only rows
-- of the teams named in the transaction setting `a2a.team_ids` (set by the server for every request); with no
-- setting nothing is visible. FORCE makes the policy apply to the tables' owner too. Superusers and roles
-- with BYPASSRLS are exempt, so team mode refuses to start with such a role.

CREATE TABLE teams (
  team_id    uuid        PRIMARY KEY,
  name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO teams (team_id, name) VALUES ('00000000-0000-4000-8000-000000000001', 'Local');

CREATE FUNCTION a2a_team_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('a2a.team_ids', true), ''), '{}')::uuid[]
$$;

ALTER TABLE events ADD COLUMN team_id uuid;
UPDATE events SET team_id = '00000000-0000-4000-8000-000000000001';
ALTER TABLE events ALTER COLUMN team_id SET NOT NULL, ADD FOREIGN KEY (team_id) REFERENCES teams;
ALTER TABLE events DROP CONSTRAINT events_pkey, ADD PRIMARY KEY (team_id, event_id);
DROP INDEX events_session_observed_idx;
CREATE INDEX events_team_session_observed_idx ON events (team_id, session_ref, observed_at);

ALTER TABLE session_index ADD COLUMN team_id uuid;
UPDATE session_index SET team_id = '00000000-0000-4000-8000-000000000001';
ALTER TABLE session_index ALTER COLUMN team_id SET NOT NULL, ADD FOREIGN KEY (team_id) REFERENCES teams;
ALTER TABLE session_index DROP CONSTRAINT session_index_pkey, ADD PRIMARY KEY (team_id, session_ref);

ALTER TABLE reporters ADD COLUMN team_id uuid;
UPDATE reporters SET team_id = '00000000-0000-4000-8000-000000000001';
ALTER TABLE reporters ALTER COLUMN team_id SET NOT NULL, ADD FOREIGN KEY (team_id) REFERENCES teams;
ALTER TABLE reporters DROP CONSTRAINT reporters_pkey, ADD PRIMARY KEY (team_id, reporter_id);

ALTER TABLE session_reporters ADD COLUMN team_id uuid;
UPDATE session_reporters SET team_id = '00000000-0000-4000-8000-000000000001';
ALTER TABLE session_reporters ALTER COLUMN team_id SET NOT NULL, ADD FOREIGN KEY (team_id) REFERENCES teams;
ALTER TABLE session_reporters DROP CONSTRAINT session_reporters_pkey, ADD PRIMARY KEY (team_id, session_ref);

ALTER TABLE contact_gaps ADD COLUMN team_id uuid;
UPDATE contact_gaps SET team_id = '00000000-0000-4000-8000-000000000001';
ALTER TABLE contact_gaps ALTER COLUMN team_id SET NOT NULL, ADD FOREIGN KEY (team_id) REFERENCES teams;
ALTER TABLE contact_gaps DROP CONSTRAINT contact_gaps_pkey, ADD PRIMARY KEY (team_id, reporter_id, lost_at);

ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE events FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON events USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));
ALTER TABLE session_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_index FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON session_index USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));
ALTER TABLE reporters ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporters FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON reporters USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));
ALTER TABLE session_reporters ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_reporters FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON session_reporters USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));
ALTER TABLE contact_gaps ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_gaps FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON contact_gaps USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));
