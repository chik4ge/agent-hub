import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import type { JsonObject, Task, TaskState } from "../src/domain.js";
import type { CreateTaskRecord, ConversationPage, ConversationPageQuery, OutboxEntry, TaskEventStreamPage, TaskRepository } from "../src/repository.js";
import { canonicalRequest } from "../src/security.js";
import { TaskService } from "../src/service.js";

class DashboardRepository implements TaskRepository {
  async healthCheck(): Promise<void> {}
  async createTask(_input: CreateTaskRecord): Promise<Task> { throw new Error("dashboard is read-only"); }
  async listTasks(_ownerId: string, _state: TaskState | undefined, _limit: number): Promise<Task[]> { return []; }
  async claimTask(_ownerId: string, _taskId: string, _agentId: string, _claimKey: string, _leaseSeconds: number): Promise<Task | null> { return null; }
  async completeTask(_ownerId: string, _taskId: string, _agentId: string, _key: string, _expectedVersion: number, _result: JsonObject): Promise<Task | null> { return null; }
  async failTask(_ownerId: string, _taskId: string, _agentId: string, _key: string, _expectedVersion: number, _error: JsonObject): Promise<Task | null> { return null; }
  async consumeAuthNonce(): Promise<boolean> { return true; }
  async claimOutbox(_workerId: string, _limit: number): Promise<OutboxEntry[]> { return []; }
  async markOutboxPublished(_eventId: string, _workerId: string): Promise<void> {}
  async retryOutbox(_eventId: string, _workerId: string, _delayMs: number): Promise<void> {}
  async readTaskEventPage(_ownerId: string, afterSequence: string, _limit: number): Promise<TaskEventStreamPage> { return { rows: [], nextSequence: afterSequence, hasMore: false }; }
  async readConversationPage(_ownerId: string, _query: ConversationPageQuery): Promise<ConversationPage> {
    return {
      tasks: [{
        id: "task-12345678", origin: "mozuku", assignee: "meme", state: "completed",
        input: { message: "hello password=hidden-value", apiToken: "do-not-show" },
        result: { answer: "Bearer abcdefghijklmnop", nested: { access_token: "value" } }, error: null,
        createdAt: "2026-12-27T09:00:00.000Z", updatedAt: "2026-12-27T09:01:00.000Z", responseAt: "2026-12-27T09:01:00.000Z",
      }],
      totalCount: 1,
      activeCount: 0,
      latestUpdatedAt: "2026-12-27T09:01:00.000Z",
    };
  }
}

const dashboardIdentity = { agentId: "owner", ownerId: "home", scopes: ["tasks:read"], allowedAgents: ["meme", "mozuku"] };
const agentIdentity = { agentId: "meme", ownerId: "home", scopes: ["tasks:read"], allowedAgents: ["meme", "mozuku"] };

function createDashboardApp() {
  const repository = new DashboardRepository();
  const config = {
    authMode: "dev-token",
    devTokens: new Map([["owner-test-token", dashboardIdentity], ["agent-test-token", agentIdentity]]),
    allowedOrigins: new Set<string>(["https://agent-hub.chik4ge.me"]),
  } as Config;
  return createApp({
    config,
    repository,
    service: new TaskService(repository),
    eventService: {} as never,
    museHookService: {} as never,
  });
}

function createHmacDashboardApp() {
  const repository = new DashboardRepository();
  const config = {
    authMode: "worker-hmac",
    workerHmacSecret: "test-only-hmac-secret-that-is-long-enough",
    allowedOrigins: new Set<string>(["https://agent-hub.chik4ge.me"]),
  } as Config;
  const app = createApp({ config, repository, service: new TaskService(repository), eventService: {} as never, museHookService: {} as never });
  return { app, repository, secret: config.workerHmacSecret };
}

function signedDashboardRequest(secret: string, agentId = "owner"): Request {
  const url = "http://agent-hub.test/v1/dashboard/conversations";
  const body = JSON.stringify({ page: 1, pageSize: 20 });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const ownerId = "home";
  const scopes = "tasks:read";
  const allowedAgents = "meme mozuku";
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const canonical = canonicalRequest(timestamp, nonce, "POST", "/v1/dashboard/conversations", bodyHash, agentId, ownerId, scopes, allowedAgents);
  const signature = createHmac("sha256", secret).update(canonical).digest("hex");
  return new Request(url, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "x-agent-hub-agent": agentId,
      "x-agent-hub-owner": ownerId,
      "x-agent-hub-scopes": scopes,
      "x-agent-hub-allowed-agents": allowedAgents,
      "x-agent-hub-timestamp": timestamp,
      "x-agent-hub-nonce": nonce,
      "x-agent-hub-signature": signature,
    },
  });
}

test("dashboard returns redacted conversation data with private no-store headers", async () => {
  const app = createDashboardApp();
  const response = await app.request("http://agent-hub.test/v1/dashboard/conversations", {
    method: "POST",
    headers: { Authorization: "Bearer owner-test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ page: 1, pageSize: 20 }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const data = await response.json() as { items: Array<{ input: JsonObject; result: JsonObject }> };
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0]?.input.apiToken, "[redacted]");
  assert.equal(data.items[0]?.input.message, "hello password=[redacted]");
  assert.equal(data.items[0]?.result.answer, "Bearer [redacted]");
  assert.equal((data.items[0]?.result.nested as JsonObject).access_token, "[redacted]");
});

test("dashboard rejects missing credentials and ordinary MCP agent identities", async () => {
  const app = createDashboardApp();
  const missing = await app.request("http://agent-hub.test/v1/dashboard/conversations", { method: "POST", body: "{}" });
  assert.equal(missing.status, 401);
  const agent = await app.request("http://agent-hub.test/v1/dashboard/conversations", {
    method: "POST",
    headers: { Authorization: "Bearer agent-test-token", "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(agent.status, 403);
});

test("dashboard query is read-only and accepts only bounded filters", async () => {
  const app = createDashboardApp();
  const response = await app.request("http://agent-hub.test/v1/dashboard/conversations", {
    method: "POST",
    headers: { Authorization: "Bearer owner-test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ page: 1, pageSize: 500 }),
  });
  assert.equal(response.status, 400);
  const extra = await app.request("http://agent-hub.test/v1/dashboard/conversations", {
    method: "POST",
    headers: { Authorization: "Bearer owner-test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ task: "write" }),
  });
  assert.equal(extra.status, 400);
});

test("origin dashboard accepts the fixed HMAC owner identity and rejects direct or MCP agent requests", async () => {
  const { app, secret } = createHmacDashboardApp();
  const allowed = await app.fetch(signedDashboardRequest(secret));
  assert.equal(allowed.status, 200);
  const agent = await app.fetch(signedDashboardRequest(secret, "meme"));
  assert.equal(agent.status, 403);
  const direct = await app.request("http://agent-hub.test/v1/dashboard/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(direct.status, 401);
});
