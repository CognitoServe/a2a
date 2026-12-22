-- 0010: Level 1 (D-045, D-046, D-047).
-- Activity category of tool and permission events, mapped on the reporter from a fixed table; never a tool name.
ALTER TABLE events ADD COLUMN activity text
  CHECK (activity IN ('read', 'search', 'edit', 'create', 'command', 'web', 'delegate', 'other'));
-- Idle: a session that started and has not had a turn yet. The latest activity category of each session.
ALTER TABLE session_index DROP CONSTRAINT session_index_status_check;
ALTER TABLE session_index ADD CONSTRAINT session_index_status_check
  CHECK (status IN ('idle', 'working', 'needs_approval', 'your_turn', 'failed', 'ended'));
ALTER TABLE session_index ADD COLUMN last_activity text;
-- Agent processes the reporter counted on its device (counts only, no identities), with the time of the count.
ALTER TABLE reporters
  ADD COLUMN claude_code_processes smallint CHECK (claude_code_processes BETWEEN 0 AND 64),
  ADD COLUMN codex_processes       smallint CHECK (codex_processes BETWEEN 0 AND 64),
  ADD COLUMN processes_at          timestamptz;
-- A name the session's owner typed for it; shown to the owner only. Deleted with the session's events by retention.
CREATE TABLE session_names (
  team_id     uuid NOT NULL REFERENCES teams,
  session_ref text NOT NULL CHECK (session_ref ~ '^[0-9a-f]{64}$'),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  PRIMARY KEY (team_id, session_ref)
);
ALTER TABLE session_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_names FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON session_names USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));
