import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { AppError, type Identity } from "./domain.js";
import type { Config } from "./config.js";
import type { TaskRepository } from "./repository.js";

const MAX_CLOCK_SKEW_SECONDS = 60;

export function createAuthenticator(config: Config, repository: TaskRepository): (request: Request) => Promise<Identity> {
  if (config.authMode === "dev-token") {
    return async (request) => {
      const token = bearerToken(request);
      const identity = config.devTokens.get(token);
      if (!identity) throw new AppError(401, "invalid_token", "Bearer token is invalid");
      return { ...identity, scopes: [...identity.scopes], allowedAgents: [...identity.allowedAgents] };
    };
  }
  return async (request) => authenticateWorkerRequest(request, config.workerHmacSecret, repository);
}

export async function authenticateWorkerRequest(request: Request, secret: string, repository: TaskRepository): Promise<Identity> {
  const agentId = request.headers.get("x-agent-hub-agent");
  const ownerId = request.headers.get("x-agent-hub-owner");
  const scopeText = request.headers.get("x-agent-hub-scopes") ?? "";
  const allowlistText = request.headers.get("x-agent-hub-allowed-agents") ?? "";
  const timestampText = request.headers.get("x-agent-hub-timestamp") ?? "";
  const nonce = request.headers.get("x-agent-hub-nonce") ?? "";
  const providedSignature = request.headers.get("x-agent-hub-signature") ?? "";
  const timestamp = Number(timestampText);
  const now = Math.floor(Date.now() / 1000);
  if (!agentId || !ownerId || !nonce || !Number.isInteger(timestamp) || Math.abs(now - timestamp) > MAX_CLOCK_SKEW_SECONDS) {
    throw new AppError(401, "invalid_worker_assertion", "Worker assertion is missing or expired");
  }
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(nonce)) throw new AppError(401, "invalid_worker_assertion", "Worker assertion nonce is malformed");
  const scopes = splitList(scopeText);
  const allowedAgents = splitList(allowlistText);
  const body = await request.clone().arrayBuffer();
  const bodyHash = createHash("sha256").update(Buffer.from(body)).digest("hex");
  const path = new URL(request.url).pathname + new URL(request.url).search;
  const canonical = canonicalRequest(timestampText, nonce, request.method, path, bodyHash, agentId, ownerId, scopeText, allowlistText);
  const expectedSignature = createHmac("sha256", secret).update(canonical).digest("hex");
  if (!constantTimeEqual(providedSignature, expectedSignature)) {
    throw new AppError(401, "invalid_worker_assertion", "Worker assertion signature did not match");
  }
  const consumed = await repository.consumeAuthNonce(nonce, new Date((timestamp + MAX_CLOCK_SKEW_SECONDS) * 1000));
  if (!consumed) throw new AppError(401, "replayed_worker_assertion", "Worker assertion nonce was already used");
  return { agentId, ownerId, scopes, allowedAgents };
}

export function canonicalRequest(
  timestamp: string,
  nonce: string,
  method: string,
  path: string,
  bodyHash: string,
  agentId: string,
  ownerId: string,
  scopes: string,
  allowedAgents: string,
): string {
  return [timestamp, nonce, method.toUpperCase(), path, bodyHash, agentId, ownerId, scopes, allowedAgents].join("\n");
}

function bearerToken(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  if (!match?.[1]) throw new AppError(401, "missing_token", "A Bearer token is required");
  return match[1];
}

function splitList(value: string): string[] {
  return [...new Set(value.split(" ").map((entry) => entry.trim()).filter(Boolean))];
}

function constantTimeEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]+$/i.test(left) || left.length !== right.length || left.length % 2 !== 0) return false;
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
