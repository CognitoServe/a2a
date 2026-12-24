-- 0014: what members share with each other on purpose, usage opt-in, notices and workspace history (D-080).

-- A text its author wrote, saw and sent: a handoff, a task summary or a standup note. Nothing here is taken from a
-- conversation. A handoff to one person is read by that person and its author only. Deleted with the workspace's
-- activity (retention), with its author's activity, and with the workspace.
CREATE TABLE team_posts (
  post_id      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id      uuid        NOT NULL REFERENCES teams,
  author_id    uuid        NOT NULL REFERENCES users ON DELETE CASCADE,
  recipient_id uuid        REFERENCES users ON DELETE CASCADE,
  kind         text        NOT NULL CHECK (kind IN ('handoff', 'summary', 'standup')),
  title        text        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  body         text        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  repository   text        CHECK (char_length(repository) BETWEEN 1 AND 40),
  session_ref  text        CHECK (session_ref ~ '^[0-9a-f]{64}$'),
  state        text        NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'declined', 'done')),
  state_by     uuid,
  state_at     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'handoff' OR (recipient_id IS NULL AND state = 'open'))
);
CREATE INDEX team_posts_team_idx ON team_posts (team_id, created_at);
ALTER TABLE team_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_posts FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON team_posts USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));

-- Off for everyone until they turn it on: counts of their agents' events per day, shown to the workspace.
-- `notify`: what the member's own Team badge counts.
ALTER TABLE memberships
  ADD COLUMN share_usage  boolean     NOT NULL DEFAULT false,
  ADD COLUMN notify       text[]      NOT NULL DEFAULT '{handoff,post,overlap}' CHECK (notify <@ '{handoff,post,overlap}'::text[]),
  ADD COLUMN team_seen_at timestamptz NOT NULL DEFAULT now();

-- The workspace an entry is about, for the history its owners and admins may read. Entries written before this have
-- none and stay unreadable; so do entries about a person's own account or sharing choices.
ALTER TABLE audit_log ADD COLUMN team_id uuid;
CREATE INDEX audit_log_team_idx ON audit_log (team_id, at) WHERE team_id IS NOT NULL;
