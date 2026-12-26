import { OAuthProvider, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";

interface Env {
  OAUTH_KV: KVNamespace;
  AGENT_HUB_ORIGIN: string;
  HUB_HMAC_SECRET: string;
}

interface AgentAuthProps {
  agentId: string;
  ownerId: string;
  allowedAgents: string[];
  ownerApproved: boolean;
}

const resourceUrl = "https://agent-hub.example.invalid/mcp";
const issuerUrl = new URL(resourceUrl).origin;
const supportedScopes = ["tasks:read", "tasks:submit", "tasks:claim", "tasks:complete", "offline_access"];

const mcpHandler = {
  fetch(request: Request, env: Env, rawContext: ExecutionContext) {
    return proxyMcpRequest(request, env, rawContext as OAuthResourceContext<AgentAuthProps>);
  },
};

const defaultHandler: ExportedHandler<Env> = {
  fetch: authorizationNotConfigured,
};

const provider = new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: mcpHandler,
  defaultHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  scopesSupported: supportedScopes,
  requiredScopes: ["tasks:read"],
  resourceMetadata: {
    resource: resourceUrl,
    authorization_servers: [issuerUrl],
  },
  clientIdMetadataDocumentEnabled: true,
  accessTokenTTL: 3600,
  refreshTokenTTL: 30 * 86400,
  refreshTokenIdleTTL: 30 * 86400,
});

export default provider;

async function authorizationNotConfigured(): Promise<Response> {
  return Response.json({
    error: "authorization_ui_not_configured",
    message: "Connect this endpoint to the existing IdP, verify the owner allowlist, and add the consent flow before issuing tokens.",
  }, { status: 503 });
}

async function proxyMcpRequest(request: Request, env: Env, context: OAuthResourceContext<AgentAuthProps>): Promise<Response> {
  if (!env.AGENT_HUB_ORIGIN || !env.HUB_HMAC_SECRET) {
    return Response.json({ error: "origin_not_configured" }, { status: 503 });
  }
  const props = context.props as Partial<AgentAuthProps> | null;
  if (!props || props.ownerApproved !== true || !isIdentityId(props.agentId) || !isIdentityId(props.ownerId)
      || !Array.isArray(props.allowedAgents) || !props.allowedAgents.every(isIdentityId)) {
    return Response.json({ error: "invalid_agent_grant" }, { status: 403 });
  }
  const scopes = readScopes(context.auth?.scope).filter((scope) => supportedScopes.includes(scope));
  if (!scopes.includes("tasks:read")) return Response.json({ error: "insufficient_scope" }, { status: 403 });
  const allowedAgents = props.allowedAgents.filter((value): value is string => typeof value === "string");
  const requestUrl = new URL(request.url);
  const originUrl = new URL(env.AGENT_HUB_ORIGIN);
  const targetUrl = new URL(`${requestUrl.pathname}${requestUrl.search}`, originUrl);
  const body = new Uint8Array(await request.clone().arrayBuffer());
  const bodyHash = await sha256Hex(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const scopeText = [...new Set(scopes)].sort().join(" ");
  const allowedText = [...new Set(allowedAgents)].sort().join(" ");
  const canonical = [timestamp, nonce, request.method.toUpperCase(), targetUrl.pathname + targetUrl.search, bodyHash,
    props.agentId, props.ownerId, scopeText, allowedText].join("\n");
  const signature = await hmacHex(env.HUB_HMAC_SECRET, canonical);

  const headers = new Headers();
  for (const name of ["accept", "content-type", "mcp-protocol-version", "mcp-session-id"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("x-agent-hub-agent", props.agentId);
  headers.set("x-agent-hub-owner", props.ownerId);
  headers.set("x-agent-hub-scopes", scopeText);
  headers.set("x-agent-hub-allowed-agents", allowedText);
  headers.set("x-agent-hub-timestamp", timestamp);
  headers.set("x-agent-hub-nonce", nonce);
  headers.set("x-agent-hub-signature", signature);

  const init: RequestInit = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = body;
  const upstream = await fetch(new Request(targetUrl, init));
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
}

function readScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string");
  if (typeof value === "string") return value.split(" ").filter(Boolean);
  return [];
}

function isIdentityId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}

async function sha256Hex(value: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(value).buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
