import { AppError } from "./domain.js";

export type AuthMode = "dev-token" | "worker-hmac";

export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  authMode: AuthMode;
  devTokens: Map<string, { agentId: string; ownerId: string; scopes: string[]; allowedAgents: string[] }>;
  workerHmacSecret: string;
  eventSubscriptionEncryptionKey: string;
  museHookBearerToken: string;
  allowedOrigins: Set<string>;
  kafkaBrokers: string[];
  kafkaTopic: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? "8788");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port");
  const authMode = env.AUTH_MODE ?? "dev-token";
  if (authMode !== "dev-token" && authMode !== "worker-hmac") throw new Error("AUTH_MODE must be dev-token or worker-hmac");
  if (env.NODE_ENV === "production" && authMode !== "worker-hmac") {
    throw new Error("Production requires AUTH_MODE=worker-hmac");
  }
  const devTokens = parseDevTokens(env.DEV_AGENT_TOKENS_JSON ?? "{}");
  const workerHmacSecret = env.WORKER_HMAC_SECRET ?? "";
  if (authMode === "worker-hmac" && Buffer.byteLength(workerHmacSecret, "utf8") < 32) {
    throw new Error("WORKER_HMAC_SECRET must be at least 32 bytes in worker-hmac mode");
  }
  const eventSubscriptionEncryptionKey = env.EVENT_SUBSCRIPTION_ENCRYPTION_KEY ?? "";
  if (authMode === "worker-hmac" && Buffer.byteLength(eventSubscriptionEncryptionKey, "utf8") < 32) {
    throw new Error("EVENT_SUBSCRIPTION_ENCRYPTION_KEY must be at least 32 bytes in worker-hmac mode");
  }
  const museHookBearerToken = env.MUSE_HOOK_BEARER_TOKEN ?? "";
  if (museHookBearerToken && (!/^[A-Za-z0-9_-]{43,128}$/.test(museHookBearerToken) || Buffer.byteLength(museHookBearerToken, "utf8") < 32)) {
    throw new Error("MUSE_HOOK_BEARER_TOKEN must be a base64url token with at least 32 random bytes");
  }
  const allowedOrigins = new Set((env.ALLOWED_ORIGINS ?? "http://localhost:8788,http://127.0.0.1:8788")
    .split(",").map((entry) => entry.trim()).filter(Boolean));
  return {
    port,
    host: env.HOST ?? (env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1"),
    databaseUrl: env.DATABASE_URL ?? databaseUrlFromEnvironment(env),
    authMode,
    devTokens,
    workerHmacSecret,
    eventSubscriptionEncryptionKey,
    museHookBearerToken,
    allowedOrigins,
    kafkaBrokers: (env.KAFKA_BROKERS ?? "").split(",").map((value) => value.trim()).filter(Boolean),
    kafkaTopic: env.KAFKA_TOPIC ?? "agent-hub.task-events",
  };
}

function databaseUrlFromEnvironment(env: NodeJS.ProcessEnv): string {
  const host = env.DATABASE_HOST ?? "localhost";
  const database = env.DATABASE_NAME ?? "agent_hub";
  const user = env.DATABASE_USER ?? (env.NODE_ENV === "production" ? "" : "agent_hub");
  const password = env.DATABASE_PASSWORD ?? (env.NODE_ENV === "production" ? "" : "agent_hub_dev");
  if (!user || !password) throw new Error("DATABASE_PASSWORD and DATABASE_USER are required when DATABASE_URL is not set");
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:5432/${encodeURIComponent(database)}`;
}

function parseDevTokens(raw: string): Config["devTokens"] {
  let values: unknown;
  try {
    values = JSON.parse(raw);
  } catch {
    throw new Error("DEV_AGENT_TOKENS_JSON must be valid JSON");
  }
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("DEV_AGENT_TOKENS_JSON must be an object");
  const tokens = new Map<string, Config["devTokens"] extends Map<string, infer V> ? V : never>();
  for (const [token, value] of Object.entries(values)) {
    if (!token || token.length < 16) throw new Error("Development bearer tokens must be at least 16 characters");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid identity entry for token ${token}`);
    const candidate = value as Record<string, unknown>;
    const agentId = candidate.agentId;
    const ownerId = candidate.ownerId;
    const scopes = candidate.scopes;
    const allowedAgents = candidate.allowedAgents ?? [];
    if (typeof agentId !== "string" || !agentId || typeof ownerId !== "string" || !ownerId || !isStringArray(scopes) || !isStringArray(allowedAgents)) {
      throw new Error(`Invalid identity entry for token ${token}`);
    }
    tokens.set(token, { agentId, ownerId, scopes, allowedAgents });
  }
  return tokens;
}

export function assertAllowedOrigin(request: Request, config: Config): void {
  const origin = request.headers.get("origin");
  if (origin && !config.allowedOrigins.has(origin)) {
    throw new AppError(403, "origin_not_allowed", "Request Origin is not on the configured allowlist");
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}
