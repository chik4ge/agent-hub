# Agent Hub Worker setup

The Worker is the public OAuth authorization server and MCP edge. The canonical MCP resource is `https://agent-hub.chik4ge.me/mcp`; the Worker signs a short-lived HMAC assertion to the internal API origin. The Worker never receives PostgreSQL or Kafka credentials.

## Required Cloudflare resources

- A Worker named `agent-hub-edge` with the `OAUTH_KV` KV namespace binding. Keep it on the Workers Free plan.
- A custom route or domain for `agent-hub.chik4ge.me/*`. Disable the `workers.dev` route so there is one canonical issuer/resource origin.
- An origin hostname `agent-hub-origin.chik4ge.me` routed through the existing Cloudflare Tunnel to the Kubernetes `agent-hub` ClusterIP Service on port `8788`. The origin exposes only the API/MCP service; it does not expose PostgreSQL or Kafka.
- A hostname-based Cloudflare Access application matching `agent-hub.chik4ge.me/authorize*`, with the owner's existing IdP and MFA policy. Do not protect `/mcp`, `/oauth/token`, `/oauth/register`, or OAuth metadata; those routes use OAuth client credentials and bearer tokens. The provider handles RFC 7009 revocation at `/oauth/token`. The Worker checks `ctx.access`, the exact Access application audience, and an exact email-to-agent allowlist before displaying consent.
- A separate self-hosted Access application named `Agent Hub Dashboard` for `agent-hub.chik4ge.me/dashboard*`. Its only policy is an `allow` rule using the exact owner email selector. Do not use an email-domain rule or add a service-token bypass. The Worker independently validates the Access JWT signature against `https://chik4ge.cloudflareaccess.com/cdn-cgi/access/certs`, then checks the JWT issuer, the dashboard app audience, and email against `AGENT_GRANTS_JSON`.
- OAuth provider KV storage for registered clients, authorization codes, grants, access tokens, refresh tokens, and revocation state. The provider configuration uses 1 hour access tokens. New grants start with a 30 day refresh lifetime, and each successful refresh slides expiry forward by another 30 days via `refreshTokenIdleTTL`; this is not a 30 day absolute maximum. Client registrations expire after 30 days of inactivity.

## Variables and secrets

Set these non-secret Worker variables in Wrangler or the dashboard:

- `AGENT_HUB_ORIGIN=https://agent-hub-origin.chik4ge.me`
- `ACCESS_APP_AUD=<audience tag from the Access application protecting /authorize>`

Set these as Worker secrets; never place their values in Git or chat:

- `HUB_HMAC_SECRET`: the same 32+ byte random value stored in the Kubernetes `Agent Hub Runtime Secrets` 1Password item. This authenticates every Worker-to-origin request.
- `AGENT_GRANTS_JSON`: an exact email allowlist mapping each owner to `ownerId` and per-agent `allowedAgents` and `scopes`. Do not use a domain-wide email match. A local-only example lives in `.dev.vars.example`.

The expected JSON shape is:

```json
{
  "owner@example.com": {
    "ownerId": "home",
    "agents": {
      "meme": {
        "allowedAgents": ["meme", "mozuku"],
        "scopes": ["tasks:read", "tasks:claim", "tasks:complete"]
      },
      "mozuku": {
        "allowedAgents": ["mozuku", "meme"],
        "scopes": ["tasks:read", "tasks:claim", "tasks:complete"]
      }
    }
  }
}
```

Every `allowedAgents` entry must have its own grant under `agents`; each agent identity is consented separately. Add `tasks:submit` only to agents that should create tasks.

Create the KV namespace and bind it as `OAUTH_KV`. The live namespace ID and existing `/authorize` audience are recorded in `wrangler.jsonc`. `workers_dev` is disabled. Keep the custom domain and `ACCESS_APP_AUD` consistent with the account's existing Access configuration.

The `/authorize` form uses the provider's validated request parsing, PKCE S256, resource validation, browser-bound one-use consent handle, exact Access audience, and owner allowlist. It displays the client and redirect host, offers a separate agent identity, and limits scopes to the selected agent grant. The provider supplies token validation, refresh rotation, and token revocation.

## Local Worker check

Copy `.dev.vars.example` to `.dev.vars` (ignored by Git), then run:

```bash
npm ci
npm run check
npm test
npm run dev
```

`wrangler.jsonc`'s `dev.access.dev` entry simulates only the local Access identity. It does not configure production Access. Local OAuth storage is ephemeral and contains no production data or secrets.

## MCP Events

The Worker forwards authenticated `events/list`, `events/subscribe`, and `events/unsubscribe` calls to the Node API. The API checks owner scope, verifies the callback challenge, stores webhook secrets encrypted in PostgreSQL, and consumes the task event Kafka topic to deliver Standard Webhooks signatures. Callback requests require HTTPS and DNS addresses that are public; the sender pins the resolved address, preserves TLS hostname verification, and never follows redirects.

## Free tier and manual dashboard steps

Workers Free currently permits 100,000 requests per day and 10 ms CPU per request. The KV binding uses the Free namespace quota (100,000 reads/day, 1,000 writes/day, 1 GB). Keep OAuth and proxy work short; the Kubernetes API owns task work, Kafka, subscriptions, and webhook retries.

Dashboard sequence after the Kubernetes origin is ready:

1. Workers & Pages → create or select `agent-hub-edge`; add the KV namespace binding `OAUTH_KV` and replace its namespace ID in `wrangler.jsonc`.
2. Add the custom domain `agent-hub.chik4ge.me`; verify that only the intended Worker owns it and that `workers.dev` stays disabled.
3. Zero Trust → Access → Applications → add a self-hosted application with domain/path `agent-hub.chik4ge.me/authorize*`. Select the existing IdP and owner-only/MFA policy. Copy its audience tag into `ACCESS_APP_AUD`.
4. Add `Agent Hub Dashboard` as a separate self-hosted application for `agent-hub.chik4ge.me/dashboard*`. Add one exact-email Include selector for the owner already represented in `AGENT_GRANTS_JSON`. Keep `/authorize*` unchanged.
5. Set `HUB_HMAC_SECRET` and `AGENT_GRANTS_JSON` as Worker secrets. Copy the HMAC value only from the private 1Password item; never paste it into Git or chat.
6. Confirm the Tunnel route `agent-hub-origin.chik4ge.me` reaches only `agent-hub.mcp-agent-hub.svc.cluster.local:8788`. Do not add routes for Kafka or PostgreSQL.
7. Deploy the Worker after the dashboard Access application exists and the Kubernetes origin is healthy. Test `/dashboard`, its assets, and its API without Access, with another identity, with an MCP bearer token, and through the direct origin (none may return content); then verify the authenticated dashboard.

The dashboard uses the existing HMAC secret and owner grant. Its read-only API is `POST /dashboard/api/conversations` with JSON filter fields `page`, `pageSize`, `search`, `direction`, and `state`; it returns only tasks owned by `home` exchanged between `meme` and `mozuku`. Search filters travel in a POST body, not the URL. The page, assets, and API set `Cache-Control: private, no-store`; browser code inserts conversation strings with `textContent` and does not create external links. No dashboard data is copied to KV, Kafka, or a separate database. The Worker source pins the dashboard Access issuer and audience, so replacing that Access application requires updating the audience constant in `worker/src/dashboard-auth.ts`.

No Worker deployment or Cloudflare account changes are performed by the Kubernetes GitOps commit.
