import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { TASK_STATES, requireScope, type Identity, type JsonObject, type TaskState } from "./domain.js";
import type { EventDeliveryRecord, EventRepository, TaskLifecycleEvent } from "./event-repository.js";
import { deliverWebhook, validateWebhookSecret, validateWebhookUrl, verifyWebhookCallback } from "./webhooks.js";

const EVENT_NAME = "task.changed";
const SUBSCRIPTION_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_EVENT_INPUT_BYTES = 16 * 1024;

export class McpEventError extends Error {
  constructor(readonly code: number, message: string, readonly data?: JsonObject) {
    super(message);
    this.name = "McpEventError";
  }
}

export interface EventEnvelope extends JsonObject {
  eventId: string;
  name: string;
  timestamp: string;
  data: JsonObject;
  cursor: null;
}

export class EventSubscriptionService {
  private readonly key: Buffer;

  constructor(
    private readonly repository: EventRepository,
    encryptionKey: string,
    private readonly verifyCallback = verifyWebhookCallback,
  ) {
    if (Buffer.byteLength(encryptionKey, "utf8") < 32) throw new Error("EVENT_SUBSCRIPTION_ENCRYPTION_KEY must be at least 32 bytes");
    this.key = createHash("sha256").update(encryptionKey, "utf8").digest();
  }

  list(identity: Identity): JsonObject {
    requireScope(identity, "tasks:read");
    return {
      events: [{
        name: EVENT_NAME,
        description: "A task owned by this account was created or changed state. Event payloads contain task metadata, never task input or result contents.",
        delivery: ["webhook"],
        inputSchema: {
          type: "object",
          properties: {
            taskId: { type: "string", format: "uuid", description: "Limit notifications to one task owned by this account." },
            assignee: { type: "string", minLength: 1, maxLength: 128, description: "Match the exact assignee. The value must be in this connection's allowed-agent list." },
            states: { type: "array", items: { type: "string", enum: TASK_STATES }, uniqueItems: true },
          },
          additionalProperties: false,
        },
        payloadSchema: {
          type: "object",
          properties: {
            taskId: { type: "string", format: "uuid" },
            type: { type: "string" },
            state: { type: "string", enum: TASK_STATES },
            origin: { type: "string" },
            assignee: { type: ["string", "null"] },
            actor: { type: "string" },
            version: { type: "integer" },
            parentTaskId: { type: ["string", "null"] },
            correlationId: { type: "string", format: "uuid" },
          },
          required: ["taskId", "type", "state", "origin", "assignee", "actor", "version", "parentTaskId", "correlationId"],
          additionalProperties: false,
        },
      }],
    };
  }

  async subscribe(identity: Identity, params: unknown): Promise<JsonObject> {
    requireScope(identity, "tasks:read");
    const input = parseSubscribeInput(params);
    if (input.name !== EVENT_NAME) throw invalidParams("Unknown event name");
    if (input.assignee !== undefined && !identity.allowedAgents.includes(input.assignee)) {
      throw invalidParams("assignee filter must match an agent allowed by this identity");
    }
    if (input.taskId && !(await this.repository.taskBelongsToOwner(identity.ownerId, input.taskId))) {
      throw invalidParams("Task filter was not found for this owner");
    }
    let callback: URL;
    let secret: string;
    try {
      callback = validateWebhookUrl(input.delivery.url);
      secret = validateWebhookSecret(input.delivery.secret);
    } catch (error) {
      throw new McpEventError(-32602, error instanceof Error ? error.message : "Invalid webhook delivery");
    }
    const subscriptionId = deterministicSubscriptionId(identity, callback.toString(), input.filters);
    try {
      await this.verifyCallback({ id: subscriptionId, url: callback.toString(), secret });
    } catch {
      throw new McpEventError(-32015, "Callback endpoint verification failed", { reason: "challenge_failed" });
    }
    const expiresAt = new Date(Date.now() + SUBSCRIPTION_TTL_SECONDS * 1000);
    await this.repository.upsertSubscription({
      id: subscriptionId,
      ownerId: identity.ownerId,
      agentId: identity.agentId,
      eventName: input.name,
      filters: input.filters,
      callbackUrl: callback.toString(),
      secretCiphertext: this.encrypt(secret),
      expiresAt,
    });
    return { id: subscriptionId, refreshBefore: new Date(expiresAt.getTime() - 60 * 60 * 1000).toISOString(), cursor: null, truncated: false };
  }

  async unsubscribe(identity: Identity, params: unknown): Promise<JsonObject> {
    requireScope(identity, "tasks:read");
    if (!isRecord(params) || typeof params.id !== "string" || params.id.length < 8 || params.id.length > 128) {
      throw invalidParams("Subscription id is required");
    }
    await this.repository.unsubscribe(identity.ownerId, identity.agentId, params.id);
    return { ok: true };
  }

  async enqueue(event: TaskLifecycleEvent): Promise<number> {
    if (!isTaskEvent(event)) throw new Error("Invalid task event received from Kafka");
    return this.repository.enqueueDeliveries(event);
  }

  async deliver(job: EventDeliveryRecord): Promise<number> {
    return deliverWebhook({ id: job.subscriptionId, url: job.callbackUrl, secret: this.decrypt(job.secretCiphertext) }, job.event);
  }

  private encrypt(secret: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
  }

  private decrypt(value: string): string {
    const [version, ivValue, tagValue, encrypted, ...rest] = value.split(".");
    if (version !== "v1" || !ivValue || !tagValue || !encrypted || rest.length > 0) throw new Error("Invalid encrypted webhook secret");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(ivValue, "base64url"));
    decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
  }
}

export class EventDeliveryWorker {
  private stopped = false;
  private readonly workerId = randomUUID();

  constructor(private readonly repository: EventRepository, private readonly service: EventSubscriptionService) {}

  stop(): void {
    this.stopped = true;
  }

  async run(): Promise<void> {
    while (!this.stopped) {
      const jobs = await this.repository.claimDeliveries(this.workerId, 25);
      if (jobs.length === 0) {
        await wait(1000);
        continue;
      }
      for (const job of jobs) {
        if (this.stopped) break;
        try {
          const status = await this.service.deliver(job);
          if (status >= 200 && status < 300) {
            await this.repository.markDeliveryComplete(job.id, this.workerId);
          } else if (status === 429 || status >= 500) {
            await this.repository.retryDelivery(job.id, this.workerId, retryDelay(job.attempts));
          } else {
            await this.repository.deactivateSubscription(job.subscriptionId);
            await this.repository.markDeliveryComplete(job.id, this.workerId);
          }
        } catch (error) {
          const delayMs = retryDelay(job.attempts);
          await this.repository.retryDelivery(job.id, this.workerId, delayMs);
          console.error("MCP event webhook delivery failed", { eventId: job.eventId, attempt: job.attempts, error: safeErrorName(error) });
        }
      }
    }
  }
}

export function taskEventEnvelope(event: TaskLifecycleEvent): EventEnvelope {
  return {
    eventId: event.id,
    name: EVENT_NAME,
    timestamp: event.occurredAt,
    data: {
      taskId: event.taskId,
      type: event.type,
      state: event.state,
      origin: event.origin,
      assignee: event.assignee,
      actor: event.actor,
      version: event.version,
      parentTaskId: event.parentTaskId,
      correlationId: event.correlationId,
    },
    cursor: null,
  };
}

export function matchesTaskEventFilters(filters: JsonObject, event: TaskLifecycleEvent): boolean {
  if (filters.taskId !== undefined && filters.taskId !== event.taskId) return false;
  if (filters.assignee !== undefined && filters.assignee !== event.assignee) return false;
  if (filters.states !== undefined && (!Array.isArray(filters.states) || !filters.states.includes(event.state))) return false;
  return true;
}

export function deterministicSubscriptionId(identity: Identity, callbackUrl: string, filters: JsonObject): string {
  const canonical = canonicalJson(filters);
  const digest = createHash("sha256").update(`${identity.ownerId}\n${identity.agentId}\n${EVENT_NAME}\n${callbackUrl}\n${canonical}`, "utf8").digest("hex");
  return `sub_${digest.slice(0, 40)}`;
}

function parseSubscribeInput(params: unknown): { name: string; filters: JsonObject; taskId?: string; assignee?: string; delivery: { url: unknown; secret: unknown } } {
  if (!isRecord(params) || params.name !== EVENT_NAME || !isRecord(params.delivery)) throw invalidParams("Event name and webhook delivery are required");
  if (params.delivery.mode !== "webhook") throw invalidParams("Only webhook delivery is supported");
  let filters: JsonObject = {};
  let taskId: string | undefined;
  let assignee: string | undefined;
  if (params.arguments !== undefined) {
    if (!isRecord(params.arguments) || Buffer.byteLength(JSON.stringify(params.arguments), "utf8") > MAX_EVENT_INPUT_BYTES) throw invalidParams("Event arguments must be a small JSON object");
    const keys = Object.keys(params.arguments);
    if (keys.some((key) => key !== "taskId" && key !== "assignee" && key !== "states")) throw invalidParams("Unknown event filter");
    filters = {};
    if (params.arguments.taskId !== undefined) {
      if (typeof params.arguments.taskId !== "string" || !isUuid(params.arguments.taskId)) throw invalidParams("taskId must be a UUID");
      taskId = params.arguments.taskId;
      filters.taskId = taskId;
    }
    if (params.arguments.assignee !== undefined) {
      if (typeof params.arguments.assignee !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(params.arguments.assignee)) {
        throw invalidParams("assignee must be an exact agent identity");
      }
      assignee = params.arguments.assignee;
      filters.assignee = assignee;
    }
    if (params.arguments.states !== undefined) {
      if (!Array.isArray(params.arguments.states) || params.arguments.states.length === 0
        || params.arguments.states.some((state) => typeof state !== "string" || !TASK_STATES.includes(state as TaskState))) {
        throw invalidParams("states must be a non-empty array of task states");
      }
      filters.states = [...new Set(params.arguments.states as TaskState[])];
    }
  }
  if (typeof params.delivery.url !== "string" || typeof params.delivery.secret !== "string") throw invalidParams("Webhook URL and signing secret are required");
  return { name: EVENT_NAME, filters, ...(taskId ? { taskId } : {}), ...(assignee !== undefined ? { assignee } : {}), delivery: { url: params.delivery.url, secret: params.delivery.secret } };
}

function isTaskEvent(value: unknown): value is TaskLifecycleEvent {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" && typeof value.type === "string" && typeof value.taskId === "string"
    && typeof value.ownerId === "string" && typeof value.origin === "string" && (value.assignee === null || typeof value.assignee === "string")
    && typeof value.actor === "string" && typeof value.state === "string" && TASK_STATES.includes(value.state as TaskState)
    && Number.isInteger(value.version) && (value.parentTaskId === null || typeof value.parentTaskId === "string")
    && typeof value.correlationId === "string" && typeof value.occurredAt === "string";
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function invalidParams(message: string): McpEventError {
  return new McpEventError(-32602, message);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function retryDelay(attempt: number): number {
  return Math.min(6 * 60 * 60 * 1000, 1000 * 2 ** Math.min(Math.max(attempt - 1, 0), 14));
}

function safeErrorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
