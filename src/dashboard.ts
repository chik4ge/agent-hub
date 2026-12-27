import { AppError, type Identity, type JsonObject } from "./domain.js";
import type { ConversationTaskRecord } from "./repository.js";

export const DASHBOARD_OWNER_ID = "home";
export const DASHBOARD_AGENT_ID = "owner";
export const DASHBOARD_AGENTS = ["meme", "mozuku"] as const;

export interface DashboardConversation {
  taskId: string;
  origin: string;
  assignee: string;
  state: string;
  input: JsonObject;
  result: JsonObject | null;
  error: JsonObject | null;
  createdAt: string;
  updatedAt: string;
  responseAt: string | null;
}

export function assertDashboardIdentity(identity: Identity): void {
  if (identity.ownerId !== DASHBOARD_OWNER_ID
      || identity.agentId !== DASHBOARD_AGENT_ID
      || !identity.scopes.includes("tasks:read")
      || !DASHBOARD_AGENTS.every((agent) => identity.allowedAgents.includes(agent))) {
    throw new AppError(403, "dashboard_access_denied", "Dashboard access is not allowed");
  }
}

export function toDashboardConversation(task: ConversationTaskRecord): DashboardConversation {
  return {
    taskId: task.id,
    origin: task.origin,
    assignee: task.assignee,
    state: task.state,
    input: redactJsonObject(task.input),
    result: task.result === null ? null : redactJsonObject(task.result),
    error: task.error === null ? null : redactJsonObject(task.error),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    responseAt: task.responseAt,
  };
}

export function redactJsonObject(value: JsonObject): JsonObject {
  return redactValue(value, 0) as JsonObject;
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 12) return "[nested content omitted]";
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactValue(item, depth + 1));
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value).slice(0, 200)) {
      output[key] = isSecretKey(key) ? "[redacted]" : redactValue(entry, depth + 1);
    }
    return output;
  }
  return value;
}

function isSecretKey(value: string): boolean {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return ["password", "passwd", "secret", "token", "apikey", "authorization", "cookie", "credential", "privatekey", "hmac"]
    .some((part) => normalized.includes(part));
}

function redactString(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/\b(?:sk-(?:proj-)?|sk_live_|rk_live_|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/gi, "[redacted credential]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted credential]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted JWT]")
    .replace(/\b((?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,\s;]+)/gi, "$1[redacted]")
    .replace(/([?&](?:token|api[_-]?key|password|secret)=)[^&#\s]+/gi, "$1[redacted]")
    .replace(/https?:\/\/[^:/\s@]+:[^@\s/]+@/gi, "https://[redacted]@");
}
