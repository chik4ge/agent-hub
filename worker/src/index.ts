import {
  AuthorizationError,
  CimdFetchError,
  OAuthProvider,
  type ConsentDescription,
  type OAuthHelpers,
  type OAuthResourceContext,
} from "@cloudflare/workers-oauth-provider";
import { isIdentityId as isValidIdentityId, normalizeEmail, parseOwnerGrants, type OwnerGrant } from "./grants.js";
import { DASHBOARD_ACCESS_AUDIENCE, DASHBOARD_ACCESS_ISSUER, verifyDashboardAccessEmail } from "./dashboard-auth.js";
import { dashboardCss, dashboardHtml, dashboardJs } from "./dashboard-page.js";

interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  AGENT_HUB_ORIGIN: string;
  HUB_HMAC_SECRET: string;
  AGENT_GRANTS_JSON: string;
  ACCESS_APP_AUD: string;
}

interface AgentAuthProps {
  agentId: string;
  ownerId: string;
  allowedAgents: string[];
  ownerApproved: boolean;
}

const resourceUrl = "https://agent-hub.chik4ge.me/mcp";
const issuerUrl = new URL(resourceUrl).origin;
const supportedScopes = ["tasks:read", "tasks:submit", "tasks:claim", "tasks:complete", "offline_access"];

const mcpHandler = {
  fetch(request: Request, env: Env, rawContext: ExecutionContext) {
    return proxyMcpRequest(request, env, rawContext as OAuthResourceContext<AgentAuthProps>);
  },
};

const defaultHandler: ExportedHandler<Env> = { fetch: defaultRequestHandler };

const provider = new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: mcpHandler,
  defaultHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  clientRegistrationTTL: 30 * 86400,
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

async function defaultRequestHandler(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  if (new URL(request.url).pathname.startsWith("/dashboard")) return dashboardHandler(request, env);
  return authorizationHandler(request, env, context);
}

async function authorizationHandler(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/authorize") return new Response("Not found", { status: 404 });
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }
  const email = await accessEmail(context, env.ACCESS_APP_AUD);
  if (!email) return new Response("Sign in through the configured Cloudflare Access policy.", { status: 403 });
  let ownerGrant: OwnerGrant | undefined;
  try {
    ownerGrant = parseOwnerGrants(env.AGENT_GRANTS_JSON)[email];
  } catch {
    return new Response("Authorization is not configured for this owner.", { status: 503 });
  }
  if (!ownerGrant) return new Response("This identity is not allowed to authorize Agent Hub.", { status: 403 });

  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    try {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      consent.headers.set("Content-Type", "text/html; charset=utf-8");
      consent.headers.set("Cache-Control", "no-store");
      return new Response(renderConsentPage(details, consent.handle, email, ownerGrant), { headers: consent.headers });
    } catch (error) {
      return authorizationErrorResponse(error);
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response("Invalid consent form.", { status: 400 });
  }
  const postedEmail = normalizeEmail(String(form.get("email") ?? ""));
  const handle = String(form.get("handle") ?? "");
  if (!handle || postedEmail !== email) return new Response("This authorization form is invalid or expired.", { status: 400 });
  try {
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const agentId = String(form.get("agentId") ?? "");
    const agentGrant = ownerGrant.agents[agentId];
    if (!agentGrant) return new Response("This agent is not allowed for the signed-in owner.", { status: 403 });
    const selectedScopes = [...new Set(form.getAll("scope").map(String))];
    const allowedScopes = new Set([...agentGrant.scopes, "offline_access"]);
    if (selectedScopes.length === 0 || !selectedScopes.includes("tasks:read")) {
      return new Response("The selected agent needs the tasks:read scope.", { status: 400 });
    }
    if (selectedScopes.some((scope) => !allowedScopes.has(scope))) {
      return new Response("The selected scope is not allowed for this agent.", { status: 400 });
    }
    const approved = await oauth.approveConsent(request, handle, { scope: selectedScopes });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: oauthSubject(ownerGrant.ownerId, agentId),
      metadata: {},
      scope: approved.request.scope,
      props: {
        ownerId: ownerGrant.ownerId,
        agentId,
        allowedAgents: agentGrant.allowedAgents,
        ownerApproved: true,
      },
    });
    approved.headers.set("Location", redirectTo);
    approved.headers.set("Cache-Control", "no-store");
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    return authorizationErrorResponse(error);
  }
}

async function dashboardHandler(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  if (!pathname.startsWith("/dashboard")) return privateResponse("Not found", 404);
  let ownerGrants: Record<string, OwnerGrant>;
  try {
    ownerGrants = parseOwnerGrants(env.AGENT_GRANTS_JSON);
  } catch {
    return privateResponse("Dashboard owner is not configured.", 503);
  }
  const assertion = request.headers.get("cf-access-jwt-assertion");
  if (!assertion) return privateResponse("Cloudflare Access authentication is required.", 401);
  let ownerEmail: string | null = null;
  try {
    ownerEmail = await verifyDashboardAccessEmail(
      assertion,
      DASHBOARD_ACCESS_ISSUER,
      DASHBOARD_ACCESS_AUDIENCE,
      Object.keys(ownerGrants),
    );
  } catch {
    ownerEmail = null;
  }
  if (!ownerEmail) return privateResponse("Dashboard access is not allowed.", 403);
  const ownerGrant = ownerGrants[ownerEmail];
  if (!ownerGrant) return privateResponse("Dashboard access is not allowed.", 403);

  if (request.method !== "GET" && request.method !== "HEAD" && pathname !== "/dashboard/api/conversations") {
    return privateResponse("Method not allowed", 405, { Allow: "GET, HEAD" });
  }
  if (pathname === "/dashboard" || pathname === "/dashboard/") {
    return staticDashboardResponse(request.method, dashboardHtml, "text/html; charset=utf-8");
  }
  if (pathname === "/dashboard/styles.css") {
    return staticDashboardResponse(request.method, dashboardCss, "text/css; charset=utf-8");
  }
  if (pathname === "/dashboard/app.js") {
    return staticDashboardResponse(request.method, dashboardJs, "text/javascript; charset=utf-8");
  }
  if (pathname !== "/dashboard/api/conversations") return privateResponse("Not found", 404);
  if (request.method !== "POST") return privateResponse("Method not allowed", 405, { Allow: "POST" });
  if (request.headers.get("origin") !== resourceUrlOrigin()) return privateResponse("Request origin is not allowed.", 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateResponse("JSON is required.", 415);
  }
  if (!env.AGENT_HUB_ORIGIN || !env.HUB_HMAC_SECRET) return privateResponse("Dashboard origin is not configured.", 503);

  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > 4096) return privateResponse("Request is too large.", 413);
  try {
    JSON.parse(new TextDecoder().decode(body));
  } catch {
    return privateResponse("Invalid JSON.", 400);
  }
  const ownerIdentity = ownerGrant.agents.owner;
  if (!ownerIdentity || !ownerIdentity.scopes.includes("tasks:read")
      || !ownerIdentity.allowedAgents.includes("meme") || !ownerIdentity.allowedAgents.includes("mozuku")) {
    return privateResponse("Dashboard owner is not allowed.", 403);
  }
  return proxyDashboardRequest(request, body, env, ownerGrant.ownerId);
}

function resourceUrlOrigin(): string {
  return new URL(resourceUrl).origin;
}

function staticDashboardResponse(method: string, content: string, contentType: string): Response {
  const headers = dashboardHeaders(contentType);
  return new Response(method === "HEAD" ? null : content, { status: 200, headers });
}

function privateResponse(body: string, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(body, { status, headers: dashboardHeaders("text/plain; charset=utf-8", extraHeaders) });
}

function dashboardHeaders(contentType: string, extraHeaders?: Record<string, string>): Headers {
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "private, no-store, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'",
  });
  for (const [name, value] of Object.entries(extraHeaders ?? {})) headers.set(name, value);
  return headers;
}

async function proxyDashboardRequest(request: Request, body: Uint8Array, env: Env, ownerId: string): Promise<Response> {
  let originUrl: URL;
  try {
    originUrl = new URL(env.AGENT_HUB_ORIGIN);
  } catch {
    return privateResponse("Dashboard origin is not configured.", 503);
  }
  if (originUrl.username || originUrl.password || originUrl.search || originUrl.hash
      || (originUrl.protocol !== "https:" && !isLoopbackHost(originUrl.hostname))) {
    return privateResponse("Dashboard origin is not configured.", 503);
  }
  const targetUrl = new URL("/v1/dashboard/conversations", originUrl);
  const bodyHash = await sha256Hex(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const scopes = "tasks:read";
  const allowedAgents = "meme mozuku";
  const agentId = "owner";
  const canonical = [timestamp, nonce, "POST", targetUrl.pathname, bodyHash, agentId, ownerId, scopes, allowedAgents].join("\n");
  const signature = await hmacHex(env.HUB_HMAC_SECRET, canonical);
  const headers = new Headers({
    "Accept": "application/json",
    "Content-Type": "application/json",
    "x-agent-hub-agent": agentId,
    "x-agent-hub-owner": ownerId,
    "x-agent-hub-scopes": scopes,
    "x-agent-hub-allowed-agents": allowedAgents,
    "x-agent-hub-timestamp": timestamp,
    "x-agent-hub-nonce": nonce,
    "x-agent-hub-signature": signature,
  });
  let upstream: Response;
  const requestBody = new ArrayBuffer(body.byteLength);
  new Uint8Array(requestBody).set(body);
  try {
    upstream = await fetch(new Request(targetUrl, { method: "POST", headers, body: requestBody, redirect: "manual" }));
  } catch {
    return privateResponse("Dashboard data is temporarily unavailable.", 502);
  }
  if (upstream.status >= 300 && upstream.status < 400) return privateResponse("Dashboard data is temporarily unavailable.", 502);
  const contentType = upstream.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) return privateResponse("Dashboard data is temporarily unavailable.", 502);
  return new Response(upstream.body, { status: upstream.status, headers: dashboardHeaders("application/json; charset=utf-8") });
}

async function accessEmail(context: ExecutionContext, expectedAudience: string): Promise<string | null> {
  if (!context.access || !expectedAudience || context.access.aud !== expectedAudience) return null;
  const identity = await context.access.getIdentity();
  return typeof identity?.email === "string" ? normalizeEmail(identity.email) : null;
}

function renderConsentPage(details: ConsentDescription, handle: string, email: string, owner: OwnerGrant): string {
  const agents = Object.entries(owner.agents).map(([agentId, grant]) => {
    const label = `${agentId} — ${grant.scopes.join(", ") || "no task scopes"}`;
    return `<option value="${escapeHtml(agentId)}">${escapeHtml(label)}</option>`;
  }).join("");
  const requested = details.scope;
  const scopes = requested.map((scope) => {
    const allowed = Object.values(owner.agents).some((agent) => agent.scopes.includes(scope)) || scope === "offline_access";
    return `<label><input type="checkbox" name="scope" value="${escapeHtml(scope)}"${allowed ? " checked" : " disabled"}> ${escapeHtml(scope)}${allowed ? "" : " (not granted to any configured agent)"}</label>`;
  }).join("<br>");
  const clientDomain = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : "The client registered itself; its name is not verified.";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Authorize Agent Hub</title><body><main><h1>Authorize ${escapeHtml(details.clientName)}</h1><p>${clientDomain} Tokens will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>${details.redirectIsLoopback ? "<p><strong>This sends access to an app on this computer.</strong> Continue only if you just started the authorization.</p>" : ""}<p>Signed in as <strong>${escapeHtml(email)}</strong>. Choose the agent identity this client may use.</p><form method="post"><input type="hidden" name="handle" value="${escapeHtml(handle)}"><input type="hidden" name="email" value="${escapeHtml(email)}"><label for="agentId">Agent identity</label><select id="agentId" name="agentId" required>${agents}</select><fieldset><legend>Requested scopes</legend>${scopes}</fieldset><p><button name="decision" value="approve">Allow</button> <button name="decision" value="deny">Deny</button></p></form></main></body></html>`;
}

function authorizationErrorResponse(error: unknown): Response {
  if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
  if (error instanceof AuthorizationError) return new Response(escapeHtml(error.description), { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  if (error instanceof CimdFetchError) return new Response("The OAuth client metadata could not be verified.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  throw error;
}

function oauthSubject(ownerId: string, agentId: string): string {
  const value = new TextEncoder().encode(`${ownerId}\u0000${agentId}`);
  const bytes = Array.from(value, (byte) => String.fromCharCode(byte)).join("");
  return `agent_${btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

async function proxyMcpRequest(request: Request, env: Env, context: OAuthResourceContext<AgentAuthProps>): Promise<Response> {
  if (!env.AGENT_HUB_ORIGIN || !env.HUB_HMAC_SECRET) {
    return Response.json({ error: "origin_not_configured" }, { status: 503 });
  }
  const props = context.props as Partial<AgentAuthProps> | null;
  if (!props || props.ownerApproved !== true || !isValidIdentityId(props.agentId) || !isValidIdentityId(props.ownerId)
      || !Array.isArray(props.allowedAgents) || !props.allowedAgents.every(isValidIdentityId)) {
    return Response.json({ error: "invalid_agent_grant" }, { status: 403 });
  }
  const scopes = readScopes(context.auth?.scope).filter((scope) => supportedScopes.includes(scope));
  if (!scopes.includes("tasks:read")) return Response.json({ error: "insufficient_scope" }, { status: 403 });
  const allowedAgents = props.allowedAgents.filter((value): value is string => typeof value === "string");
  const requestUrl = new URL(request.url);
  let originUrl: URL;
  try {
    originUrl = new URL(env.AGENT_HUB_ORIGIN);
  } catch {
    return Response.json({ error: "origin_not_configured" }, { status: 503 });
  }
  if (originUrl.username || originUrl.password || originUrl.search || originUrl.hash
      || (originUrl.protocol !== "https:" && !isLoopbackHost(originUrl.hostname))) {
    return Response.json({ error: "origin_not_configured" }, { status: 503 });
  }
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
  if (upstream.status >= 300 && upstream.status < 400) {
    return Response.json({ error: "origin_redirect_not_allowed" }, { status: 502 });
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
}

function readScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string");
  if (typeof value === "string") return value.split(" ").filter(Boolean);
  return [];
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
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
