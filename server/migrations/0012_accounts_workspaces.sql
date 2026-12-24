-- 0012: accounts with email and provider sign-in, workspace owners, sharing choices, device requests (Phase 2, D-068 to D-071).

-- An address is stored only after its owner proved control of it (a mailed link, or the provider's verified address),
-- so it can identify an account. Accounts created from an invitation link may have none; accounts created with Google or
-- GitHub have no password until they set one.
ALTER TABLE users
  ADD COLUMN email text CHECK (email = lower(email) AND length(email) <= 254 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  ALTER COLUMN password_hash DROP NOT NULL;
CREATE UNIQUE INDEX users_email_idx ON users (email);

-- `subject` is the provider's fixed account ID, never the address, which can change hands.
CREATE TABLE identities (
  provider   text        NOT NULL CHECK (provider IN ('google', 'github')),
  subject    text        NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  user_id    uuid        NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  UNIQUE (user_id, provider)
);

-- Single-use mailed links; only SHA-256 of the token is stored.
CREATE TABLE email_tokens (
  token_hash bytea       PRIMARY KEY CHECK (length(token_hash) = 32),
  purpose    text        NOT NULL CHECK (purpose IN ('register', 'reset', 'email')),
  email      text        NOT NULL,
  user_id    uuid        REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  CHECK ((purpose = 'register') = (user_id IS NULL))
);

-- A provider sign-in in progress: bound to one browser (`browser_hash`), single use, 10 minutes.
CREATE TABLE oauth_states (
  state_hash      bytea       PRIMARY KEY CHECK (length(state_hash) = 32),
  browser_hash    bytea       NOT NULL CHECK (length(browser_hash) = 32),
  provider        text        NOT NULL CHECK (provider IN ('google', 'github')),
  verifier        text        NOT NULL,
  link_user_id    uuid        REFERENCES users ON DELETE CASCADE,
  invitation_hash bytea,
  remember        boolean     NOT NULL DEFAULT false,
  expires_at      timestamptz NOT NULL
);

-- `client` is a coarse description ("Edge on Windows"), so people recognise their own sign-ins; never an address.
ALTER TABLE login_sessions
  ADD COLUMN session_id       uuid        NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN client           text        CHECK (length(client) <= 60),
  ADD COLUMN idle_seconds     integer     NOT NULL DEFAULT 43200 CHECK (idle_seconds > 0),
  ADD COLUMN authenticated_at timestamptz NOT NULL DEFAULT now();

-- Every workspace has an owner. The first admin of each existing team becomes its owner; other admins stay admins.
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner', 'admin', 'member'));
UPDATE memberships m SET role = 'owner' FROM (
  SELECT DISTINCT ON (team_id) team_id, user_id FROM memberships WHERE role = 'admin' ORDER BY team_id, created_at, user_id
) first WHERE m.team_id = first.team_id AND m.user_id = first.user_id;

-- `activity`: status plus activity categories. Opt-in: nobody is moved to it.
ALTER TABLE memberships DROP CONSTRAINT memberships_sharing_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_sharing_check CHECK (sharing IN ('nothing', 'status_only', 'activity'));

-- Invitations can be listed and revoked, limited to one address, and reused up to `max_uses` times. `used_at` marks an
-- invitation that no longer works (used up, or revoked).
ALTER TABLE invitations
  ADD COLUMN invitation_id uuid    NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN email         text,
  ADD COLUMN max_uses      integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 50),
  ADD COLUMN uses          integer NOT NULL DEFAULT 0 CHECK (uses >= 0);
ALTER TABLE invitations DROP CONSTRAINT invitations_role_check;
ALTER TABLE invitations ADD CONSTRAINT invitations_role_check CHECK (role IN ('owner', 'admin', 'member'));

-- Projects (labels a member chose, D-040) that this member hides from a workspace. Hidden sessions stay visible to them.
CREATE TABLE hidden_projects (
  team_id    uuid NOT NULL REFERENCES teams,
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  repository text NOT NULL CHECK (char_length(repository) BETWEEN 1 AND 40),
  PRIMARY KEY (team_id, user_id, repository)
);
ALTER TABLE hidden_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE hidden_projects FORCE ROW LEVEL SECURITY;
CREATE POLICY team_isolation ON hidden_projects USING (team_id = ANY (a2a_team_ids())) WITH CHECK (team_id = ANY (a2a_team_ids()));

-- A computer asking to be connected (D-070). It holds the secret; the person sees the short code in the app and in the
-- browser, and approves there while signed in. Single use, 10 minutes; only hashes are stored.
CREATE TABLE device_requests (
  secret_hash bytea       PRIMARY KEY CHECK (length(secret_hash) = 32),
  code_hash   bytea       NOT NULL UNIQUE CHECK (length(code_hash) = 32),
  label       text        CHECK (length(label) <= 40),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  state       text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'denied')),
  user_id     uuid        REFERENCES users ON DELETE CASCADE,
  team_id     uuid        REFERENCES teams ON DELETE CASCADE,
  CHECK ((state = 'approved') = (user_id IS NOT NULL AND team_id IS NOT NULL))
);
CREATE INDEX device_requests_expiry_idx ON device_requests (expires_at);
