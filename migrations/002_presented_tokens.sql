CREATE TABLE IF NOT EXISTS presented_tokens (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS session_keys (
  id text PRIMARY KEY,
  secret text NOT NULL
);
