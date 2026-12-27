-- Give the Muse Hook a durable, owner-scoped replay cursor without exposing task contents.
CREATE TABLE task_event_stream_counters (
  owner_id text PRIMARY KEY,
  last_sequence bigint NOT NULL CHECK (last_sequence >= 0)
);

ALTER TABLE task_events ADD COLUMN owner_sequence bigint;

WITH ordered_events AS (
  SELECT id, row_number() OVER (PARTITION BY owner_id ORDER BY occurred_at, id) AS owner_sequence
  FROM task_events
)
UPDATE task_events AS event
SET owner_sequence = ordered_events.owner_sequence
FROM ordered_events
WHERE event.id = ordered_events.id;

INSERT INTO task_event_stream_counters (owner_id, last_sequence)
SELECT owner_id, max(owner_sequence)
FROM task_events
GROUP BY owner_id;

ALTER TABLE task_events ALTER COLUMN owner_sequence SET NOT NULL;
CREATE UNIQUE INDEX task_events_owner_sequence_idx ON task_events (owner_id, owner_sequence);
