# Architecture

## Components and trust boundaries

```mermaid
flowchart LR
  Agents[めめ / もずく / Pi] -->|MCP + OAuth token| Edge[Cloudflare Worker<br/>OAuth Provider + MCP proxy]
  Edge -->|Tunnel + request HMAC| Origin[Agent Hub API<br/>Kubernetes]
  Owner[Owner browser] -->|Access JWT; exact owner email| Dashboard[Worker dashboard<br/>JWT verification + read-only proxy]
  Dashboard -->|HMAC: owner + tasks:read| Origin
  Origin -->|transaction| DB[(PostgreSQL<br/>tasks + audit + outbox)]
  MuseHook[Muse Hook<br/>dedicated bearer] -->|queued metadata poll / SSE| Origin
  Publisher[Outbox publisher] -->|at-least-once events| Kafka[(Kafka)]
  Origin --> DB
  Origin -. reads outbox .-> Publisher
```

PostgreSQL is the source of truth. A task mutation, immutable audit event, and outbox event are committed in one PostgreSQL transaction. Kafka is a delivery channel. Kafka consumers deduplicate by event ID because delivery is at least once.

MCP clients only receive task protocol tools. They do not receive database credentials, Kafka credentials, Cloudflare service credentials, or unrestricted network access. The Worker verifies OAuth and constructs a signed assertion for the origin. The origin trusts that assertion only when its HMAC verifies, the timestamp is fresh, and the nonce has not been used. The HMAC secret is shared only between Worker and origin.

The Muse Hook uses a separate read-only bearer that is restricted in code to owner `home`, assignee `meme`, and queued event metadata. It reads the append-only `task_events` audit log directly from PostgreSQL so it can catch up independently of Kafka consumer lag. Per-owner event sequences are allocated under a transaction advisory lock and committed with the task mutation. The Hook's cursor is signed with a server-only key and binds the exact owner/assignee filter. It cannot read task input/result or mutate tasks; the Muse worker still claims work using MCP OAuth.

The personal dashboard is a separate browser route protected by its own Cloudflare Access application. It verifies the signed Access JWT, issuer, app audience, and exact owner email in the Worker, then derives the owner's `ownerId` from the existing grant and uses the existing Worker HMAC to request a read-only PostgreSQL view. The origin route accepts only the `owner` identity with `tasks:read` and the two fixed agent allowlist entries; normal agent MCP requests cannot route to the dashboard API. The page and API are no-store, the API accepts only bounded filter inputs, and task data is rendered as text after common credential redaction.

## Submit, claim, and complete

```mermaid
sequenceDiagram
  participant A as Agent
  participant H as Hub API / MCP
  participant D as PostgreSQL
  participant K as Kafka
  A->>H: submit + Idempotency-Key
  H->>D: insert task + task.created audit + outbox
  D-->>H: commit task
  H-->>A: task ID, state, version
  H->>D: publisher claims outbox batch
  H->>K: publish event with event ID
  H->>D: mark event published
  A->>H: claim(task ID, claim key, lease)
  H->>D: lock row, set agent and lease, version + 1
  D-->>A: task input, lease, version
  A->>H: complete(task ID, key, expected version, result)
  H->>D: lock row, verify holder/version/lease, commit result + audit + outbox
  D-->>A: completed task
```

## Task fields

Each task stores `id`, `owner_id`, `origin`, optional `assignee`, `state`, `input`, `result` or `error`, optional `deadline`, `claimed_by`, `lease_until`, `version`, an idempotency key, optional `parent_task_id`, and `correlation_id`. `task_events` holds immutable audit records. Task and event writes are owner-scoped.

`owner_id` is derived from the authenticated connection. A client cannot choose another owner. Assignment is accepted only when the assignee is in the connection's `allowedAgents` list or is the caller itself. Parent task IDs must point to a task owned by the same owner. A parent chain is limited to eight levels, and a child cannot be routed to an agent already present as an origin or assignee in its parent chain.

## State transitions

```mermaid
stateDiagram-v2
  [*] --> queued: submit
  queued --> claimed: claim / lease
  claimed --> queued: lease expires
  claimed --> completed: complete
  claimed --> failed: fail
  queued --> expired: deadline passes
  claimed --> expired: deadline passes
```

Expired leases return the task to `queued` inside the next claim or finish transaction and append a `task.lease_expired` event. The same agent and same claim key return the current claim while its lease remains valid. A new claim after lease expiry increments the version.

Complete and fail require the current claim holder, a live lease, and the version returned by claim. Repeating the same terminal operation with the same key and actor returns the stored terminal task. Reusing that key for a different submission body or a different terminal operation returns a conflict. A deadline that has passed is persisted as `expired` before the API returns a conflict.

## Events and retries

Supported event types are `task.created`, `task.claimed`, `task.lease_expired`, `task.completed`, `task.failed`, and `task.expired`. Events contain identifiers and state metadata, not the task input or result. Consumers fetch current task data through authorized tools.

The outbox publisher leases rows with `FOR UPDATE SKIP LOCKED`, publishes with Kafka acknowledgements, then marks rows published. Failed sends get an exponential retry delay. A worker crash lets the lease expire and another publisher retry. A successful Kafka send followed by a failed DB update can create a duplicate event. Consumers should persist processed event IDs before side effects.

MCP Events use the same Kafka topic. The origin consumes task lifecycle records and inserts one delivery job per matching owner/agent subscription in PostgreSQL before committing the Kafka offset. A unique `(event_id, subscription_id)` prevents replayed Kafka messages from creating extra jobs. Callback URLs must use HTTPS and resolve only to public addresses; the origin pins the resolved address, verifies a one-use signed challenge, does not follow redirects, and signs each delivery with Standard Webhooks headers. Subscription secrets are encrypted at rest. Delivery retries are at-least-once, so receivers should deduplicate the stable `webhook-id`. Event payloads contain task metadata but never task input or result.

Muse Hook delivery is separate from MCP webhook delivery. Poll and SSE share the same owner-scoped cursor and fixed `home`/`meme`/`queued` filter. The event ID is stable across replay; clients persist it for deduplication and use MCP `task_claim` as the final current-state check. SSE has a 240-second cap and a 15-second heartbeat; a disconnect resumes from the last persisted cursor.

This MVP has no consumer that automatically creates follow-up tasks from Kafka events. A future event-driven consumer must carry the parent and correlation IDs, enforce the same allowlist and eight-level cap, ignore events generated by its own current operation, and require owner approval for side effects.

## Authentication and scopes

- `tasks:read` lists tasks for the connection's owner.
- `tasks:submit` creates tasks for that owner.
- `tasks:claim` claims a task for the authenticated agent identity.
- `tasks:complete` completes or fails a task held by that agent.

Local `dev-token` authentication maps bearer tokens to an immutable identity and scope list. It is intended for localhost only. Production requires `worker-hmac`. Each Worker assertion signs the HTTP method, path and query, body hash, identity, scopes, allowlist, timestamp, and nonce. PostgreSQL stores consumed nonces until the assertion window expires. The OAuth Provider checks the configured resource audience and owns PKCE code flow, refresh rotation, and revocation. Cloudflare Access authenticates the browser at `/authorize`; the Worker checks the exact Access audience and owner email allowlist before showing per-agent consent. Token props retain the selected `ownerId`, `agentId`, `allowedAgents`, and owner approval, so each agent receives a separate identity. The origin only trusts a valid HMAC assertion and is exposed through an internal ClusterIP service.

OAuth scopes are checked again by the origin. Worker requests contain no client bearer token and no Kafka or database secret. Raw task content is treated as untrusted data. A task payload cannot expand a connection's scopes or authorize side effects such as publication, purchase, arbitrary code execution, or open-ended delegation.

## Runtime split

The Worker is a short request proxy and OAuth endpoint. Origin-side code handles task work, Kafka polling, and webhook delivery. OAuth and Worker routing do not run database or Kafka operations. See the [OpenAI MCP Events documentation](https://developers.openai.com/plugins/build/mcp-events).
