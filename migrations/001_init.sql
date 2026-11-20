CREATE TYPE generation_status AS ENUM ('held', 'success', 'failed', 'released');
CREATE TYPE role_match_type AS ENUM ('email', 'domain');

CREATE TABLE users (
  user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_sub text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  anonymised_at timestamptz,
  CONSTRAINT users_google_sub_length CHECK (google_sub IS NULL OR char_length(google_sub) BETWEEN 1 AND 255)
);

CREATE UNIQUE INDEX users_google_sub_active ON users (google_sub) WHERE google_sub IS NOT NULL;

CREATE TABLE generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (user_id),
  day date NOT NULL,
  status generation_status NOT NULL,
  outcome text,
  held_at timestamptz NOT NULL DEFAULT now(),
  cost_reserved numeric(12, 6) NOT NULL DEFAULT 0,
  cost numeric(12, 6),
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX generations_user_day ON generations (user_id, day);
CREATE INDEX generations_day ON generations (day);

CREATE TABLE role_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_type role_match_type NOT NULL,
  match_value text NOT NULL,
  role text NOT NULL,
  attempts_per_day integer NOT NULL CHECK (attempts_per_day >= 0),
  reason text NOT NULL,
  added_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  CONSTRAINT role_rules_match_value_lower CHECK (match_value = lower(match_value))
);

COMMENT ON TABLE users IS 'Google account id only. Email is never stored. google_sub is cleared 90 days after last_seen_at.';
COMMENT ON TABLE generations IS 'One row per AI call. Counts and spend are derived from these rows. Rows are never deleted.';
COMMENT ON TABLE role_rules IS 'Hand-edited tester rules. The only place an email may be stored.';
