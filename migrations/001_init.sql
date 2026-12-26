CREATE TABLE IF NOT EXISTS tasks (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  origin text NOT NULL,
  assignee text,
  state text NOT NULL CHECK (state IN ('queued', 'claimed', 'completed', 'failed', 'expired')),
  input jsonb NOT NULL,
  result jsonb,
  error jsonb,
  deadline timestamptz,
  claimed_by text,
  lease_until timestamptz,
  claim_key text,
  terminal_key text,
  terminal_actor text,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  parent_task_id uuid REFERENCES tasks(id),
  correlation_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, origin, idempotency_key)
);

CREATE INDEX IF NOT EXISTS tasks_owner_state_created_idx
  ON tasks (owner_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS tasks_claim_idx
  ON tasks (owner_id, assignee, state, lease_until);
CREATE INDEX IF NOT EXISTS tasks_parent_idx
  ON tasks (parent_task_id) WHERE parent_task_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_events (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks(id),
  owner_id text NOT NULL,
  event_type text NOT NULL,
  actor text NOT NULL,
  task_version integer NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS task_events_task_time_idx
  ON task_events (task_id, occurred_at);

CREATE TABLE IF NOT EXISTS outbox_events (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks(id),
  topic text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  lease_owner text,
  lease_until timestamptz,
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS outbox_pending_idx
  ON outbox_events (available_at, created_at)
  WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS auth_nonces_expires_idx ON auth_nonces (expires_at);
