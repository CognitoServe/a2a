-- 0006: reporter enrollment and credentials (D-037 §5, step 7d).
-- An enrollment code (128-bit, single use, 15 minutes) is bound to one user in one team. Using it registers a
-- reporter installation (its random reporter_id) with a 256-bit secret; only SHA-256 hashes are stored. A
-- rotation keeps the previous secret valid for 10 minutes. Revocation is checked on every request.
-- Looked up before a request's team is known (authentication), so no row-level security, like 0005.

CREATE TABLE enrollment_codes (
  code_hash  bytea       PRIMARY KEY CHECK (length(code_hash) = 32),
  team_id    uuid        NOT NULL REFERENCES teams,
  user_id    uuid        NOT NULL REFERENCES users,
  created_by uuid        NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

CREATE TABLE reporter_credentials (
  reporter_id          uuid        PRIMARY KEY,
  team_id              uuid        NOT NULL REFERENCES teams,
  user_id              uuid        NOT NULL REFERENCES users,
  label                text        CHECK (label IS NULL OR length(label) BETWEEN 1 AND 40),
  secret_hash          bytea       NOT NULL CHECK (length(secret_hash) = 32),
  previous_hash        bytea       CHECK (previous_hash IS NULL OR length(previous_hash) = 32),
  previous_valid_until timestamptz,
  enrolled_at          timestamptz NOT NULL DEFAULT now(),
  rotated_at           timestamptz NOT NULL DEFAULT now(),
  revoked_at           timestamptz
);
CREATE INDEX reporter_credentials_team_idx ON reporter_credentials (team_id, user_id);
