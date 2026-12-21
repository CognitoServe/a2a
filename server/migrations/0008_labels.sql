-- 0008: repository and branch labels (D-040, event schema version 2).
-- Both are optional and chosen by the person on their own device. `session_index` holds the newest labels of each
-- session. They live in rows that already belong to a team, so its row level security and retention cover them.
ALTER TABLE events
  ADD COLUMN repository text CHECK (char_length(repository) BETWEEN 1 AND 40),
  ADD COLUMN branch     text CHECK (char_length(branch) BETWEEN 1 AND 80),
  ADD CONSTRAINT events_branch_needs_repository CHECK (branch IS NULL OR repository IS NOT NULL);
ALTER TABLE session_index
  ADD COLUMN repository text,
  ADD COLUMN branch     text;
