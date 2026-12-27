# Agent Hub

個人エージェント間でタスクを安全に受け渡すための小さな Hub です。PostgreSQL がタスク状態の正本になり、Kafka は DB transaction と一緒に書かれる outbox を配信します。MCP と REST は同じ task service を呼びます。

## MVP の範囲

- submit、list、claim、complete、fail の REST API と MCP tools
- task owner、origin、assignee、deadline、lease、version、idempotency key、parent/correlation ID、監査イベント
- 重複 claim と complete の再試行に対する冪等性
- PostgreSQL outbox から Kafka への at-least-once 配信
- MCP Events の task.changed webhook、challenge 検証、署名、重複配送耐性、期限付き subscription
- ローカル bearer token 認証と Worker から origin への HMAC 認証
- Cloudflare Worker の OAuth Provider、Access identity、owner/agent 別同意、PKCE、resource audience 検証

Worker は `/authorize` で Cloudflare Access の audience と署名済み identity を検証し、`AGENT_GRANTS_JSON` に完全一致するメールだけに owner 同意画面を出します。`/mcp` は OAuth resource audience を検証してから、DB/Kafka の資格情報を持たない HMAC assertion を origin に送ります。Cloudflare の Access、KV、DNS、Tunnel はアカウント側で別途設定します。

## 技術選択

TypeScript / Node.js 24 の ESM 構成です。既存の `pi-discord-agent` と同じ TypeScript 系に寄せ、MCP SDK と Cloudflare Worker の型を共有しやすくしました。API は Hono、永続化は PostgreSQL、イベント配信は KafkaJS を使用します。ローカル起動に必要な DB/Kafka は Compose で用意できます。

## ローカル起動

```bash
cp .env.example .env
npm ci
docker compose up -d
npm run db:migrate
npm run dev
```

API は `http://127.0.0.1:8788`、MCP endpoint は `http://127.0.0.1:8788/mcp` です。開発用 token は `.env.example` の `local-owner-token`、`local-meme-token`、`local-mozuku-token`、`local-pi-agent-token` です。開発用認証はローカル検証専用です。

## REST で試す

```bash
curl -sS http://127.0.0.1:8788/v1/tasks \
  -H 'Authorization: Bearer local-owner-token'

curl -sS http://127.0.0.1:8788/v1/tasks \
  -H 'Authorization: Bearer local-owner-token' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-submit-001' \
  -d '{"assignee":"meme","input":{"kind":"demo","message":"hello"}}'
```

submit の返却値にある task ID を使って claim し、返された `version` を complete に渡します。

```bash
curl -sS http://127.0.0.1:8788/v1/tasks/TASK_UUID/claim \
  -H 'Authorization: Bearer local-meme-token' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-claim-001' \
  -d '{"leaseSeconds":120}'

curl -sS http://127.0.0.1:8788/v1/tasks/TASK_UUID/complete \
  -H 'Authorization: Bearer local-meme-token' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-complete-001' \
  -d '{"expectedVersion":2,"result":{"ok":true}}'
```

MCP clients can connect to `/mcp` using the same bearer token. For clients that accept static headers, the local connection is:

```json
{
  "url": "http://127.0.0.1:8788/mcp",
  "headers": {
    "Authorization": "Bearer local-owner-token"
  }
}
```

MCP tools are `tasks_list`, `task_submit`, `task_claim`, `task_complete`, and `task_fail`.

Each tool advertises its OAuth scopes in `_meta.securitySchemes` and its effect hints in `annotations`. `tasks_list` needs `tasks:read`; write tools also need their matching submit, claim, or complete scope. Missing write scopes return the MCP `mcp/www_authenticate` challenge so ChatGPT can request a step-up grant. After a descriptor or scope change, refresh the MCP connection in ChatGPT and reauthorize if prompted; an existing read-only grant is not expanded by the server.

## Kafka event check

The publisher retries transient delivery failures with backoff. A Kafka message can be delivered more than once if Kafka accepted it and the DB mark-published step failed, so consumers should deduplicate by the `event-id` header or the event JSON `id`.

```bash
docker compose exec kafka /opt/kafka/bin/kafka-console-consumer.sh \
  --bootstrap-server localhost:9092 \
  --topic agent-hub.task-events \
  --from-beginning
```

If `KAFKA_BROKERS` is empty, the API still works and outbox rows remain pending in PostgreSQL.

## Muse Hook wake stream

The Muse Hook uses a separate, read-only bearer credential. It does not receive an MCP OAuth token, the Worker HMAC secret, task input/result, database access, or write access. Requests go to the existing Tunnel origin at `https://agent-hub-origin.chik4ge.me`; Cloudflare Worker and OAuth settings do not change. The credential is fixed to owner `home`, assignee `meme`, and queued lifecycle metadata.

Poll first, following every page until `hasMore` is false:

```bash
curl -sS 'https://agent-hub-origin.chik4ge.me/v1/hooks/muse/events' \
  -H "Authorization: Bearer $MUSE_HOOK_BEARER_TOKEN"
```

Response shape:

```json
{
  "events": [
    {
      "eventId": "<stable event UUID>",
      "taskId": "<task UUID>",
      "state": "queued",
      "assignee": "meme",
      "version": 1,
      "occurredAt": "2026-12-26T00:00:00.000Z"
    }
  ],
  "cursor": "<signed cursor>",
  "hasMore": false
}
```

Poll with the returned cursor to catch up after a restart or disconnect:

```bash
curl -sS 'https://agent-hub-origin.chik4ge.me/v1/hooks/muse/events?cursor=<url-encoded-cursor>' \
  -H "Authorization: Bearer $MUSE_HOOK_BEARER_TOKEN"
```

The same cursor can be used for SSE:

```bash
curl -N -sS 'https://agent-hub-origin.chik4ge.me/v1/hooks/muse/events/stream?cursor=<url-encoded-cursor>' \
  -H "Authorization: Bearer $MUSE_HOOK_BEARER_TOKEN" \
  -H 'Accept: text/event-stream'
```

SSE sends `event: batch` records with the same response JSON and a signed cursor in the SSE `id`; it sends a heartbeat comment every 15 seconds and closes after 240 seconds with `event: end`. The script should persist the cursor from every batch, including an empty batch, and resume using `?cursor=...` or `Last-Event-ID`. Persist each `eventId` in a durable dedupe set with the queued wake record before acknowledging the cursor. Replays are at-least-once; a repeated `eventId` must not schedule the same wake twice. The existing five-minute MCP task poll remains the fallback.

The cursor is signed by a server-only key and bound to `owner=home`, `assignee=meme`, and this Hook protocol. It does not include task contents. The cursor advances across filtered events too, so an empty response can still return a newer cursor. On startup, an omitted cursor starts from the oldest retained event; the new PostgreSQL stream table is append-only. Historical queued events can be stale, so the Muse worker must use its existing MCP `task_claim` flow to confirm that a task is still queued before work.

HTTP outcomes are `200` for a poll or SSE stream, `401` for a missing or invalid bearer, `400 invalid_cursor` for a tampered cursor or one signed before the server HMAC key changed, and `503 hook_not_configured` until the dedicated Hook token is in the Kubernetes Secret. For `400 invalid_cursor`, clear the cursor and catch up from the beginning while retaining the local event-ID dedupe set. Network close or `event: end` means reconnect with the latest saved cursor; never advance the cursor based on a request that did not finish parsing.

Recommended Muse Hook wrapper codes: `0` after it durably records at least one new event and should wake the dedicated Muse worker; `10` after a clean empty stream window; `20` for a transient network/5xx error; `30` for missing/invalid auth or an invalid cursor. Confirm the Muse runtime's exit-code handling before using `10` as a non-waking outcome; only the Muse-side runtime can establish whether it suppresses a worker launch for that code.

Store the 32-byte-or-stronger base64url token as `muse_hook_bearer_token` in the existing `homelab` 1Password item `Agent Hub Runtime Secrets`, then make the same value available only through Muse's secret store. Do not put it in Git or task content. The GitOps `ExternalSecret` will map it to `MUSE_HOOK_BEARER_TOKEN` after that field exists. Replacing the value revokes the old token; the Agent Hub pod must restart after ExternalSecrets syncs the rotated value.

## OAuth Worker

`worker/` pins `@cloudflare/workers-oauth-provider` 1.5.0 and uses 1 hour access tokens. New grants start with a 30 day refresh lifetime; each successful refresh slides expiry forward by 30 days through `refreshTokenIdleTTL`, so this is not a 30 day absolute maximum. It supports CIMD and Dynamic Client Registration, PKCE S256, exact `https://agent-hub.chik4ge.me/mcp` audience binding, token refresh rotation, and revocation through the provider. Its protected MCP route forwards only signed owner/agent context to the origin. The Worker does not receive DB/Kafka credentials.

See [worker/README.md](worker/README.md) for the Cloudflare resources, variables, secret names, free-tier limits, and dashboard steps. Create and bind the OAuth KV namespace, set `ACCESS_APP_AUD`, `AGENT_HUB_ORIGIN`, `HUB_HMAC_SECRET`, and `AGENT_GRANTS_JSON`, then deploy only after the internal K8s origin is healthy. Secrets belong in 1Password and Worker secrets, never in Git or chat.

## Owner dashboard

The owner-only dashboard is served at `https://agent-hub.chik4ge.me/dashboard`. A separate Cloudflare Access application protects `/dashboard*` using an exact owner email policy. The Worker verifies the signed Access JWT's issuer, audience, and email, then signs a fixed `owner`/`tasks:read` request to the origin with the existing HMAC. The origin reads PostgreSQL tasks and terminal event timestamps for `home` tasks exchanged between `meme` and `mozuku`; the read-only route is `POST /v1/dashboard/conversations`. Ordinary agent OAuth tokens and direct origin requests cannot access it. Conversation fields are redacted for common credential labels and token formats before the Worker returns them, and the browser displays them as text. Pages and API responses are no-store.

The lifetime options follow the provider's [token and client lifetime documentation](https://github.com/cloudflare/workers-oauth-provider/blob/main/docs/advanced-configuration.md#token-and-client-lifetimes). The MCP route uses the official TypeScript SDK's stateless [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports).

## Tests

```bash
npm test
npm run worker:check
npm run worker:test
```

CI runs the unit tests and Worker type checks without credentials. The Compose-backed REST/MCP/outbox smoke check is documented in [DEVELOPMENT.md](DEVELOPMENT.md).

## Design

See [ARCHITECTURE.md](ARCHITECTURE.md) and [DEVELOPMENT.md](DEVELOPMENT.md).
