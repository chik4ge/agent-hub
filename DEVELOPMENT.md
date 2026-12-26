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
```

The unit suite covers claim retry idempotence, completion retry idempotence, and assignee allowlist enforcement. CI runs these checks without any secrets.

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

## Worker template boundary

Run `npm run worker:check` to type-check `worker/`. Before using Wrangler, update the placeholder OAuth resource URL, create and bind an OAuth KV namespace, set the origin URL to the private Tunnel service, and store `HUB_HMAC_SECRET` as a Worker secret. The Worker does not deploy or configure Cloudflare resources.

The default `/authorize` handler intentionally returns 503. Implement the existing IdP login verification, owner allowlist, and consent flow there before a client can obtain a token. Store `agentId`, `ownerId`, `allowedAgents`, and `ownerApproved: true` in the provider's encrypted token props after verified consent. No upstream auth is bypassed.
