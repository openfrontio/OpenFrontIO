-- FlockosWars account storage foundation.
-- Apply only after the API implementation is ready; this migration is additive.
CREATE TABLE IF NOT EXISTS flockoswars_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(24) NOT NULL,
  username_normalized VARCHAR(24) NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ,
  CONSTRAINT flockoswars_accounts_username_length CHECK (char_length(username) BETWEEN 3 AND 24),
  CONSTRAINT flockoswars_accounts_username_normalized_unique UNIQUE (username_normalized)
);

CREATE TABLE IF NOT EXISTS flockoswars_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES flockoswars_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  user_agent TEXT,
  ip_hash TEXT
);

CREATE INDEX IF NOT EXISTS flockoswars_sessions_account_idx ON flockoswars_sessions(account_id);
CREATE INDEX IF NOT EXISTS flockoswars_sessions_expiry_idx ON flockoswars_sessions(expires_at);

CREATE TABLE IF NOT EXISTS flockoswars_profiles (
  account_id UUID PRIMARY KEY REFERENCES flockoswars_accounts(id) ON DELETE CASCADE,
  display_name VARCHAR(32),
  avatar_key VARCHAR(64),
  country_code CHAR(2),
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS flockoswars_progression (
  account_id UUID PRIMARY KEY REFERENCES flockoswars_accounts(id) ON DELETE CASCADE,
  experience BIGINT NOT NULL DEFAULT 0 CHECK (experience >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  games_played BIGINT NOT NULL DEFAULT 0 CHECK (games_played >= 0),
  games_won BIGINT NOT NULL DEFAULT 0 CHECK (games_won >= 0),
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
