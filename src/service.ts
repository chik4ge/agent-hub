import { createHash } from "node:crypto";
import { AppError, isJsonObject, requireScope, type Identity, type JsonObject, type Task, type TaskState } from "./domain.js";
import type { TaskRepository } from "./repository.js";

export interface SubmitTaskInput {
  input: JsonObject;
  assignee?: string | null;
  deadline?: string | null;
  idempotencyKey: string;
  parentTaskId?: string | null;
  correlationId?: string;
}

export class TaskService {
  constructor(private readonly repository: TaskRepository) {}

  async list(identity: Identity, state?: TaskState, limit = 50): Promise<Task[]> {
    requireScope(identity, "tasks:read");
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new AppError(400, "invalid_limit", "limit must be between 1 and 100");
    }
    return this.repository.listTasks(identity.ownerId, state, limit);
  }

  async submit(identity: Identity, input: SubmitTaskInput): Promise<Task> {
    requireScope(identity, "tasks:submit");
    if (!isJsonObject(input.input)) throw new AppError(400, "invalid_input", "input must be a JSON object");
    const key = validateKey(input.idempotencyKey);
    const assignee = input.assignee ?? null;
    if (assignee !== null && !identity.allowedAgents.includes(assignee) && assignee !== identity.agentId) {
      throw new AppError(403, "assignee_not_allowed", "The requested assignee is outside this connection's agent allowlist");
    }
    const deadline = normalizeDeadline(input.deadline ?? null);
    const parentTaskId = input.parentTaskId ?? null;
    if (parentTaskId !== null && !isUuid(parentTaskId)) throw new AppError(400, "invalid_parent_task_id", "parentTaskId must be a UUID");
    const correlationId = input.correlationId ?? deriveCorrelationId(identity, key, input.input, assignee, deadline, parentTaskId);
    if (!isUuid(correlationId)) throw new AppError(400, "invalid_correlation_id", "correlationId must be a UUID");
    const requestHash = createHash("sha256").update(stableJson({
      input: input.input,
      assignee,
      deadline,
      parentTaskId,
      correlationId,
    })).digest("hex");
    return this.repository.createTask({
      ownerId: identity.ownerId,
      origin: identity.agentId,
      assignee,
      input: input.input,
      deadline,
      idempotencyKey: key,
      requestHash,
      parentTaskId,
      correlationId,
    });
  }

  async claim(identity: Identity, taskId: string, idempotencyKey: string, leaseSeconds = 120): Promise<Task> {
    requireScope(identity, "tasks:claim");
    validateTaskId(taskId);
    const key = validateKey(idempotencyKey);
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 3600) {
      throw new AppError(400, "invalid_lease", "leaseSeconds must be between 30 and 3600");
    }
    const task = await this.repository.claimTask(identity.ownerId, taskId, identity.agentId, key, leaseSeconds);
    if (!task) throw new AppError(404, "task_not_found", "Task was not found for this owner");
    if (task.state === "expired") throw new AppError(409, "task_expired", "Task deadline has passed");
    return task;
  }

  async complete(identity: Identity, taskId: string, key: string, expectedVersion: number, result: JsonObject): Promise<Task> {
    requireScope(identity, "tasks:complete");
    validateTaskId(taskId);
    validateKey(key);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new AppError(400, "invalid_version", "expectedVersion must be a positive integer");
    if (!isJsonObject(result)) throw new AppError(400, "invalid_result", "result must be a JSON object");
    const task = await this.repository.completeTask(identity.ownerId, taskId, identity.agentId, key, expectedVersion, result);
    if (!task) throw new AppError(404, "task_not_found", "Task was not found for this owner");
    if (task.state !== "completed") throw new AppError(409, task.state === "expired" ? "task_expired" : "task_not_claimed", "Task is no longer actively claimed");
    return task;
  }

  async fail(identity: Identity, taskId: string, key: string, expectedVersion: number, error: JsonObject): Promise<Task> {
    requireScope(identity, "tasks:complete");
    validateTaskId(taskId);
    validateKey(key);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new AppError(400, "invalid_version", "expectedVersion must be a positive integer");
    if (!isJsonObject(error)) throw new AppError(400, "invalid_error", "error must be a JSON object");
    const task = await this.repository.failTask(identity.ownerId, taskId, identity.agentId, key, expectedVersion, error);
    if (!task) throw new AppError(404, "task_not_found", "Task was not found for this owner");
    if (task.state !== "failed") throw new AppError(409, task.state === "expired" ? "task_expired" : "task_not_claimed", "Task is no longer actively claimed");
    return task;
  }
}

function validateKey(value: string): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 200 || /[\r\n]/.test(value)) {
    throw new AppError(400, "invalid_idempotency_key", "Idempotency key must contain 1 to 200 non-newline characters");
  }
  return value;
}

function validateTaskId(value: string): void {
  if (!isUuid(value)) throw new AppError(400, "invalid_task_id", "taskId must be a UUID");
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function normalizeDeadline(value: string | null): string | null {
  if (value === null) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new AppError(400, "invalid_deadline", "deadline must be a valid ISO 8601 timestamp");
  if (time <= Date.now()) throw new AppError(400, "past_deadline", "deadline must be in the future");
  return new Date(time).toISOString();
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function deriveCorrelationId(
  identity: Identity,
  idempotencyKey: string,
  input: JsonObject,
  assignee: string | null,
  deadline: string | null,
  parentTaskId: string | null,
): string {
  const bytes = createHash("sha256").update(stableJson({
    ownerId: identity.ownerId,
    origin: identity.agentId,
    idempotencyKey,
    input,
    assignee,
    deadline,
    parentTaskId,
  })).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
