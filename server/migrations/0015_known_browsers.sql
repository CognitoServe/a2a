-- 0015: browsers a person signed in with before, and protection of the audit log (security remediation, D-084).

-- Wrong passwords typed by strangers lock an account for new browsers only. A browser that signed in before carries a
-- random secret (stored here as SHA-256) and has its own limit, so nobody else can lock its owner out. It is not a
-- sign-in: the password is still needed. Deleted when the password changes and with the account.
CREATE TABLE known_browsers (
  browser_hash   bytea       PRIMARY KEY CHECK (length(browser_hash) = 32),
  user_id        uuid        NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz NOT NULL DEFAULT now(),
  failed_logins  integer     NOT NULL DEFAULT 0,
  failures_since timestamptz
);
CREATE INDEX known_browsers_user_idx ON known_browsers (user_id, last_used_at);

-- An entry about a workspace is readable only by a request scoped to that workspace, and no entry can be changed, or
-- deleted before its year is over, by the server's own database role.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_write ON audit_log FOR INSERT WITH CHECK (true);
CREATE POLICY audit_read ON audit_log FOR SELECT USING (team_id = ANY (a2a_team_ids()) OR at < now() - interval '365 days');
CREATE POLICY audit_expire ON audit_log FOR DELETE USING (at < now() - interval '365 days');

-- Codes made by an administrator for someone else are no longer accepted.
UPDATE enrollment_codes SET used_at = now() WHERE used_at IS NULL AND created_by IS DISTINCT FROM user_id;
