-- 0013: Google Antigravity as a third agent (D-073): the same fixed values as 0010 and 0011, no new kind of data.
ALTER TABLE reporters
  ADD COLUMN antigravity_processes integer CHECK (antigravity_processes BETWEEN 0 AND 64),
  ADD COLUMN antigravity_hooks     text CHECK (antigravity_hooks IN ('installed', 'none')),
  ADD COLUMN antigravity_version   text CHECK (antigravity_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$');
