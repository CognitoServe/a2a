-- 0011: which agents each reporter is connected to (D-056): fixed values only, from the reporter's heartbeat.
ALTER TABLE reporters
  ADD COLUMN claude_code_hooks   text CHECK (claude_code_hooks IN ('installed', 'none')),
  ADD COLUMN codex_hooks         text CHECK (codex_hooks IN ('installed', 'managed', 'none')),
  ADD COLUMN claude_code_version text CHECK (claude_code_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$'),
  ADD COLUMN codex_version       text CHECK (codex_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$'),
  ADD COLUMN integrations_at     timestamptz;
