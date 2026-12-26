export const TASK_STATES = ["queued", "claimed", "completed", "failed", "expired"] as const;
export type TaskState = (typeof TASK_STATES)[number];
export type JsonObject = Record<string, unknown>;

export interface Identity {
  agentId: string;
  ownerId: string;
  scopes: string[];
  allowedAgents: string[];
}

export interface Task {
  id: string;
  ownerId: string;
  origin: string;
  assignee: string | null;
  state: TaskState;
  input: JsonObject;
  result: JsonObject | null;
  error: JsonObject | null;
  deadline: string | null;
  claimedBy: string | null;
  leaseUntil: string | null;
  version: number;
  idempotencyKey: string;
  parentTaskId: string | null;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function requireScope(identity: Identity, scope: string): void {
  if (!identity.scopes.includes(scope)) {
    throw new AppError(403, "insufficient_scope", `Missing required scope ${scope}`);
  }
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
