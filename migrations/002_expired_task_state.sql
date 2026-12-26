-- Upgrade databases created before deadline expiry was represented as a terminal state.
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_state_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_state_check
  CHECK (state IN ('queued', 'claimed', 'completed', 'failed', 'expired'));
