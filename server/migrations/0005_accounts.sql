-- 0005: dashboard accounts (D-037 step 7c): users, team memberships, invitations and login sessions.
-- Only hashes of secrets are stored: scrypt for passwords, SHA-256 for invitation tokens and session cookies.
-- These tables are read before a request's teams are known (to sign in), so they have no row-level security;
-- the application never returns them except a user's own display name, login and memberships.

CREATE TABLE users (
  user_id         uuid        PRIMARY KEY,
  login           text        NOT NULL UNIQUE CHECK (login ~ '^[a-z0-9][a-z0-9._-]{2,63}$'),
  display_name    text        NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  password_hash   text        NOT NULL CHECK (password_hash LIKE 'scrypt$%'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  failed_logins   integer     NOT NULL DEFAULT 0,
  failures_since  timestamptz,
  locked_until    timestamptz
);

CREATE TABLE memberships (
  team_id    uuid        NOT NULL REFERENCES teams,
  user_id    uuid        NOT NULL REFERENCES users,
  role       text        NOT NULL CHECK (role IN ('admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);

CREATE TABLE invitations (
  token_hash bytea       PRIMARY KEY CHECK (length(token_hash) = 32),
  team_id    uuid        NOT NULL REFERENCES teams,
  role       text        NOT NULL CHECK (role IN ('admin', 'member')),
  created_by uuid        REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

CREATE TABLE login_sessions (
  session_hash bytea       PRIMARY KEY CHECK (length(session_hash) = 32),
  user_id      uuid        NOT NULL REFERENCES users,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX login_sessions_user_idx ON login_sessions (user_id);
