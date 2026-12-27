import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { AppError, type Identity, type Task } from "../src/domain.js";
import type { ConversationPage, ConversationPageQuery, CreateTaskRecord, OutboxEntry, TaskEventStreamPage, TaskRepository } from "../src/repository.js";
import { authenticateWorkerRequest, canonicalRequest } from "../src/security.js";
import { TaskService } from "../src/service.js";

class MemoryRepository implements TaskRepository {
  readonly tasks = new Map<string, Task>();
  readonly nonces = new Set<string>();
  readonly requestHashes = new Map<string, string>();
  readonly claimKeys = new Map<string, string>();
  readonly terminalKeys = new Map<string, { key: string; actor: string; state: "completed" | "failed" }>();

  async healthCheck(): Promise<void> {}

  async createTask(input: CreateTaskRecord): Promise<Task> {
    const existing = [...this.tasks.values()].find((task) => task.ownerId === input.ownerId && task.origin === input.origin && task.idempotencyKey === input.idempotencyKey);
    if (existing) {
      if (this.requestHashes.get(existing.id) !== input.requestHash) throw new AppError(409, "idempotency_conflict", "request mismatch");
      return existing;
    }
    const now = new Date().toISOString();
    const task: Task = {
      id: randomUUID(), ownerId: input.ownerId, origin: input.origin, assignee: input.assignee,
      state: "queued", input: input.input, result: null, error: null, deadline: input.deadline,
      claimedBy: null, leaseUntil: null, version: 1, idempotencyKey: input.idempotencyKey,
      parentTaskId: input.parentTaskId, correlationId: input.correlationId, createdAt: now, updatedAt: now,
    };
    this.tasks.set(task.id, task);
    this.requestHashes.set(task.id, input.requestHash);
    return task;
  }

  async listTasks(ownerId: string): Promise<Task[]> {
    return [...this.tasks.values()].filter((task) => task.ownerId === ownerId);
  }

  async claimTask(ownerId: string, taskId: string, agentId: string, claimKey: string, leaseSeconds: number): Promise<Task | null> {
    const task = this.tasks.get(taskId);
    if (!task || task.ownerId !== ownerId) return null;
    const storedClaim = this.claimKeys.get(taskId);
    if (task.state === "claimed" && task.claimedBy === agentId && storedClaim === claimKey) return task;
    if (task.state !== "queued" || (task.assignee && task.assignee !== agentId)) return task;
    const updated: Task = { ...task, state: "claimed", claimedBy: agentId, leaseUntil: new Date(Date.now() + leaseSeconds * 1000).toISOString(), version: task.version + 1, updatedAt: new Date().toISOString() };
    this.claimKeys.set(taskId, claimKey);
    this.tasks.set(taskId, updated);
    return updated;
  }

  async completeTask(ownerId: string, taskId: string, agentId: string, key: string, expectedVersion: number, result: Record<string, unknown>): Promise<Task | null> {
    return this.finish(ownerId, taskId, agentId, key, expectedVersion, "completed", result);
  }

  async failTask(ownerId: string, taskId: string, agentId: string, key: string, expectedVersion: number, error: Record<string, unknown>): Promise<Task | null> {
    return this.finish(ownerId, taskId, agentId, key, expectedVersion, "failed", error);
  }

  async consumeAuthNonce(nonce: string): Promise<boolean> {
    if (this.nonces.has(nonce)) return false;
    this.nonces.add(nonce);
    return true;
  }

  async claimOutbox(): Promise<OutboxEntry[]> { return []; }
  async markOutboxPublished(): Promise<void> {}
  async retryOutbox(): Promise<void> {}
  async readTaskEventPage(_ownerId: string, afterSequence: string): Promise<TaskEventStreamPage> {
    return { rows: [], nextSequence: afterSequence, hasMore: false };
  }
  async readConversationPage(_ownerId: string, _query: ConversationPageQuery): Promise<ConversationPage> {
    return { tasks: [], totalCount: 0, activeCount: 0, latestUpdatedAt: null };
  }

  private finish(ownerId: string, taskId: string, agentId: string, key: string, expectedVersion: number, state: "completed" | "failed", value: Record<string, unknown>): Task | null {
    const task = this.tasks.get(taskId);
    if (!task || task.ownerId !== ownerId) return null;
    const terminal = this.terminalKeys.get(taskId);
    if (task.state === state && terminal?.key === key && terminal.actor === agentId) return task;
    if (task.state === state) throw new AppError(409, "idempotency_conflict", "different terminal operation");
    if (task.state !== "claimed") return task;
    if (task.claimedBy !== agentId) throw new AppError(403, "not_claim_holder", "not holder");
    if (task.version !== expectedVersion) throw new AppError(409, "version_conflict", "stale version");
    const updated: Task = { ...task, state, result: state === "completed" ? value : null, error: state === "failed" ? value : null, version: task.version + 1, updatedAt: new Date().toISOString() };
    this.terminalKeys.set(taskId, { key, actor: agentId, state });
    this.tasks.set(taskId, updated);
    return updated;
  }
}

const identity: Identity = {
  agentId: "meme",
  ownerId: "local",
  scopes: ["tasks:read", "tasks:submit", "tasks:claim", "tasks:complete"],
  allowedAgents: ["meme", "mozuku", "pi"],
};

test("claim retries with the same key return the same claim and version", async () => {
  const repository = new MemoryRepository();
  const service = new TaskService(repository);
  const submitted = await service.submit(identity, { input: { task: "test" }, assignee: "meme", idempotencyKey: "submit-001" });

  const first = await service.claim(identity, submitted.id, "claim-001", 120);
  const retry = await service.claim(identity, submitted.id, "claim-001", 120);

  assert.equal(first.state, "claimed");
  assert.equal(first.version, 2);
  assert.deepEqual(retry, first);
});

test("repeated submit with the same key and payload returns the original task", async () => {
  const repository = new MemoryRepository();
  const service = new TaskService(repository);
  const input = { input: { task: "same" }, assignee: "meme", idempotencyKey: "submit-idempotent" };

  const first = await service.submit(identity, input);
  const retry = await service.submit(identity, input);
  assert.equal(retry.id, first.id);
  assert.equal(retry.correlationId, first.correlationId);
  await assert.rejects(
    service.submit(identity, { ...input, input: { task: "changed" } }),
    (error: unknown) => error instanceof AppError && error.code === "idempotency_conflict",
  );
});

test("completion is idempotent and rejects a different completion key", async () => {
  const repository = new MemoryRepository();
  const service = new TaskService(repository);
  const submitted = await service.submit(identity, { input: { task: "test" }, assignee: "meme", idempotencyKey: "submit-002" });
  const claimed = await service.claim(identity, submitted.id, "claim-002", 120);

  const first = await service.complete(identity, submitted.id, "complete-002", claimed.version, { answer: 42 });
  const retry = await service.complete(identity, submitted.id, "complete-002", claimed.version, { answer: 42 });
  assert.equal(first.state, "completed");
  assert.equal(first.version, 3);
  assert.deepEqual(retry, first);
  await assert.rejects(service.complete(identity, submitted.id, "complete-other", claimed.version, { answer: 43 }), (error: unknown) => error instanceof AppError && error.status === 409);
});

test("submitting to an agent outside the grant allowlist is denied", async () => {
  const service = new TaskService(new MemoryRepository());
  await assert.rejects(
    service.submit(identity, { input: { task: "test" }, assignee: "unknown-agent", idempotencyKey: "submit-003" }),
    (error: unknown) => error instanceof AppError && error.code === "assignee_not_allowed",
  );
});

test("Worker HMAC verifies request content and rejects nonce replay", async () => {
  const repository = new MemoryRepository();
  const secret = "test-only-worker-secret-long-enough-for-hmac";
  const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const agentId = "meme";
  const ownerId = "local";
  const scopes = "tasks:claim tasks:read";
  const allowedAgents = "meme pi";
  const path = "/mcp?check=1";
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const signature = createHmac("sha256", secret)
    .update(canonicalRequest(timestamp, nonce, "POST", path, bodyHash, agentId, ownerId, scopes, allowedAgents))
    .digest("hex");
  const request = new Request(`https://hub.example${path}`, {
    method: "POST",
    body,
    headers: {
      "x-agent-hub-agent": agentId,
      "x-agent-hub-owner": ownerId,
      "x-agent-hub-scopes": scopes,
      "x-agent-hub-allowed-agents": allowedAgents,
      "x-agent-hub-timestamp": timestamp,
      "x-agent-hub-nonce": nonce,
      "x-agent-hub-signature": signature,
    },
  });

  const identity = await authenticateWorkerRequest(request, secret, repository);
  assert.equal(identity.agentId, agentId);
  assert.deepEqual(identity.scopes, ["tasks:claim", "tasks:read"]);
  await assert.rejects(authenticateWorkerRequest(request, secret, repository), (error: unknown) => error instanceof AppError && error.code === "replayed_worker_assertion");
});

test("origin authentication rejects a direct MCP request without a Worker assertion", async () => {
  const request = new Request("https://agent-hub-origin.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  });
  await assert.rejects(
    authenticateWorkerRequest(request, "test-only-worker-secret-long-enough-for-hmac", new MemoryRepository()),
    (error: unknown) => error instanceof AppError && error.status === 401 && error.code === "invalid_worker_assertion",
  );
});
