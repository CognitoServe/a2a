-- 0009: the type of each session's latest event in engine order, for "last observed activity" on cards (personal V1).
-- Derived from stored events like every other index column; filled for existing sessions by the start-up recomputation
-- that the engine version bump triggers.
ALTER TABLE session_index ADD COLUMN last_event_type text;
