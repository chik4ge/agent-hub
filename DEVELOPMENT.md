# Development and smoke checks

## Prerequisites

- Node.js 24 and npm
- Docker Compose v2

The app supports Hono/Node HTTP, PostgreSQL, and Kafka. No remote credentials are required for local tests.

## Start services

```bash
cp .env.example .env
npm ci
docker compose up -d
npm run db:migrate
npm run dev
```

The local API binds to `127.0.0.1` in development. PostgreSQL uses a persistent Compose volume. The single-node Kafka container is only for local development.

## Unit and type checks

```bash
npm test
npm run worker:check
npm run worker:test
```

Unit tests cover claim retry idempotence, completion retry idempotence, assignee allowlist enforcement, Worker HMAC replay rejection, and MCP Events subscription, callback verification, signatures, and payload minimization. Worker unit tests validate exact owner/agent grants. CI runs these checks without any secrets.

## REST and MCP smoke check

Health check:

```bash
curl -fsS http://127.0.0.1:8788/healthz
```

Submit, claim, and complete using `curl` examples in the README. The claim response includes the current `version`. Use that exact value in `expectedVersion` for complete. Repeat claim with the same `Idempotency-Key` while its lease is active and verify that the returned version is unchanged. Repeat complete with the same key and verify that the stored result is returned.

MCP endpoint is `http://127.0.0.1:8788/mcp`. It uses stateless Streamable HTTP. For a protocol-level check, send a standard MCP `initialize` request, then `tools/list`, then `tools/call` requests with `Authorization: Bearer local-owner-token`. MCP clients that require a persistent protocol session are not supported by this MVP.

## Check outbox and Kafka

The app starts its publisher when `KAFKA_BROKERS` is non-empty. Submit a task, then run:

```bash
docker compose exec kafka /opt/kafka/bin/kafka-console-consumer.sh \
  --bootstrap-server localhost:9092 \
  --topic agent-hub.task-events \
  --from-beginning
```

Task mutations and their outbox rows commit atomically. If the broker is unavailable, the publisher leaves rows pending and retries after reconnect. Event delivery may repeat, so downstream consumers deduplicate by event ID.

## Worker local OAuth smoke

Copy `worker/.dev.vars.example` to `worker/.dev.vars`, then run `npm run dev` from `worker/`. Wrangler simulates the configured Access email only for local development and uses ephemeral KV. The public Worker setup must use real Access identity, a real KV namespace, and private Worker secrets. Do not use `.dev.vars` values in production.

The authorization smoke path is OAuth dynamic client registration at `/oauth/register`, `/authorize` with PKCE S256, explicit agent consent, and authorization-code exchange at `/oauth/token`. The resource is exactly `https://agent-hub.chik4ge.me/mcp`. Production authorization is gated by the Access application's exact audience and owner email allowlist. No upstream auth is bypassed.

The origin can be tested with an unauthenticated request to `/mcp`; it must return 401. Worker-origin requests use HMAC headers over method, URL, body hash, identity, scopes, allowlist, timestamp, and one-use nonce. Never provide raw database or Kafka credentials to an MCP client.
