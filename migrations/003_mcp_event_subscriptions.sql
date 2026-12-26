CREATE TABLE IF NOT EXISTS mcp_event_subscriptions (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  agent_id text NOT NULL,
  event_name text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  callback_url text NOT NULL,
  secret_ciphertext text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mcp_event_subscriptions_owner_active_idx
  ON mcp_event_subscriptions (owner_id, event_name, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS event_delivery_jobs (
  id uuid PRIMARY KEY,
  subscription_id text NOT NULL REFERENCES mcp_event_subscriptions(id),
  event_id uuid NOT NULL,
  event_name text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  lease_owner text,
  lease_until timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  UNIQUE (event_id, subscription_id)
);

CREATE INDEX IF NOT EXISTS event_delivery_jobs_pending_idx
  ON event_delivery_jobs (available_at, created_at)
  WHERE delivered_at IS NULL AND cancelled_at IS NULL;
