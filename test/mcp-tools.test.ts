import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp, createNodeServer } from "../src/app.js";
import type { Config } from "../src/config.js";
import type { JsonObject, Task, TaskState } from "../src/domain.js";
import type { EventDeliveryRecord, EventRepository, EventSubscriptionRecord, TaskLifecycleEvent } from "../src/event-repository.js";
import { EventSubscriptionService } from "../src/mcp-events.js";
import { MuseHookEventService } from "../src/muse-hook.js";
import type { ConversationPage, ConversationPageQuery, CreateTaskRecord, OutboxEntry, TaskEventStreamPage, TaskEventStreamRow, TaskRepository } from "../src/repository.js";
import { TaskService } from "../src/service.js";

const testSecret = "local-test-only-worker-hmac-secret-value";
const hookToken = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v";
const metadataUrl = "https://agent-hub.chik4ge.me/.well-known/oauth-protected-resource/mcp";

class TestRepository implements TaskRepository, EventRepository {
  readonly nonces = new Set<string>();
  hookRows: TaskEventStreamRow[] = [];
  createCalls = 0;

  async healthCheck(): Promise<void> {}
  async createTask(_input: CreateTaskRecord): Promise<Task> {
    this.createCalls += 1;
    throw new Error("Task creation must not run in this test");
  }
  async listTasks(_ownerId: string, _state: TaskState | undefined, _limit: number): Promise<Task[]> { return []; }
  async claimTask(_ownerId: string, _taskId: string, _agentId: string, _claimKey: string, _leaseSeconds: number): Promise<Task | null> { return null; }
  async completeTask(_ownerId: string, _taskId: string, _agentId: string, _key: string, _expectedVersion: number, _result: JsonObject): Promise<Task | null> { return null; }
  async failTask(_ownerId: string, _taskId: string, _agentId: string, _key: string, _expectedVersion: number, _error: JsonObject): Promise<Task | null> { return null; }
  async consumeAuthNonce(nonce: string): Promise<boolean> {
    if (this.nonces.has(nonce)) return false;
    this.nonces.add(nonce);
    return true;
  }
  async claimOutbox(_workerId: string, _limit: number): Promise<OutboxEntry[]> { return []; }
  async markOutboxPublished(_eventId: string, _workerId: string): Promise<void> {}
  async retryOutbox(_eventId: string, _workerId: string, _delayMs: number): Promise<void> {}
  async readTaskEventPage(ownerId: string, afterSequence: string, limit: number): Promise<TaskEventStreamPage> {
    if (ownerId !== "home") return { rows: [], nextSequence: afterSequence, hasMore: false };
    const rows = this.hookRows.filter((row) => BigInt(row.streamSequence) > BigInt(afterSequence))
      .sort((left, right) => Number(BigInt(left.streamSequence) - BigInt(right.streamSequence)));
    const hasMore = rows.length > limit;
    const selected = hasMore ? rows.slice(0, limit) : rows;
    return { rows: selected, nextSequence: selected.at(-1)?.streamSequence ?? afterSequence, hasMore };
  }
  async readConversationPage(_ownerId: string, _query: ConversationPageQuery): Promise<ConversationPage> {
    return { tasks: [], totalCount: 0, activeCount: 0, latestUpdatedAt: null };
  }
  async taskBelongsToOwner(_ownerId: string, _taskId: string): Promise<boolean> { return false; }
  async upsertSubscription(_subscription: EventSubscriptionRecord): Promise<void> {}
  async unsubscribe(_ownerId: string, _agentId: string, _subscriptionId: string): Promise<boolean> { return false; }
  async enqueueDeliveries(_event: TaskLifecycleEvent): Promise<number> { return 0; }
  async claimDeliveries(_workerId: string, _limit: number): Promise<EventDeliveryRecord[]> { return []; }
  async markDeliveryComplete(_deliveryId: string, _workerId: string): Promise<void> {}
  async retryDelivery(_deliveryId: string, _workerId: string, _delayMs: number): Promise<void> {}
  async deactivateSubscription(_subscriptionId: string): Promise<void> {}
}

async function withMcpServer(
  run: (url: string, repository: TestRepository) => Promise<void>,
  museHookStreamOptions?: { maxDurationMs: number; pollIntervalMs: number; heartbeatMs: number },
): Promise<void> {
  const repository = new TestRepository();
  const service = new TaskService(repository);
  const eventService = new EventSubscriptionService(repository, "test-only-event-encryption-secret-32bytes");
  const config: Config = {
    port: 0,
    host: "127.0.0.1",
    databaseUrl: "postgres://unused",
    authMode: "worker-hmac",
    devTokens: new Map(),
    workerHmacSecret: testSecret,
    eventSubscriptionEncryptionKey: "test-only-event-encryption-secret-32bytes",
    museHookBearerToken: hookToken,
    allowedOrigins: new Set(),
    kafkaBrokers: [],
    kafkaTopic: "unused",
  };
  const museHookService = new MuseHookEventService(repository, hookToken, testSecret);
  const dependencies = { config, repository, service, eventService, museHookService, ...(museHookStreamOptions ? { museHookStreamOptions } : {}) };
  const server = createNodeServer(createApp(dependencies), dependencies);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}/mcp`, repository);
  } finally {
    server.close();
    await once(server, "close");
  }
}

function hookRow(input: Partial<TaskEventStreamRow> & Pick<TaskEventStreamRow, "eventId" | "taskId" | "streamSequence">): TaskEventStreamRow {
  return {
    eventId: input.eventId,
    taskId: input.taskId,
    state: input.state ?? "queued",
    assignee: input.assignee === undefined ? "meme" : input.assignee,
    version: input.version ?? 1,
    occurredAt: input.occurredAt ?? "2026-12-26T00:00:00.000Z",
    streamSequence: input.streamSequence,
  };
}

test("Muse Hook poll is bearer protected, scope fixed, metadata only, and cursor survives reconnect", async () => {
  await withMcpServer(async (mcpUrl, repository) => {
    repository.hookRows = [
      hookRow({ eventId: "event-meme", taskId: "task-meme", streamSequence: "1" }),
      hookRow({ eventId: "event-mozuku", taskId: "task-mozuku", streamSequence: "2", assignee: "mozuku" }),
      hookRow({ eventId: "event-claimed", taskId: "task-claimed", streamSequence: "3", state: "claimed" }),
    ];
    const url = new URL("/v1/hooks/muse/events", mcpUrl).toString();
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: "Bearer wrong-token" } })).status, 401);

    const first = await fetch(url, { headers: { authorization: `Bearer ${hookToken}` } });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "no-store");
    const result = await first.json() as { events: Array<Record<string, unknown>>; cursor: string; hasMore: boolean };
    assert.equal(result.hasMore, false);
    assert.deepEqual(result.events, [{
      eventId: "event-meme", taskId: "task-meme", state: "queued", assignee: "meme", version: 1,
      occurredAt: "2026-12-26T00:00:00.000Z",
    }]);
    assert.equal(Object.hasOwn(result.events[0] ?? {}, "input"), false);
    assert.equal(Object.hasOwn(result.events[0] ?? {}, "result"), false);
    const replay = await fetch(url, { headers: { authorization: `Bearer ${hookToken}` } });
    assert.equal((await replay.json() as { events: Array<{ eventId: string }> }).events[0]?.eventId, "event-meme");

    repository.hookRows.push(hookRow({ eventId: "event-next", taskId: "task-next", streamSequence: "4" }));
    const afterRestart = await fetch(`${url}?cursor=${encodeURIComponent(result.cursor)}`, { headers: { authorization: `Bearer ${hookToken}` } });
    assert.deepEqual((await afterRestart.json() as { events: Array<{ eventId: string }> }).events.map((event) => event.eventId), ["event-next"]);
    const wrongCursorSigner = new MuseHookEventService(repository, hookToken, "different-server-signing-key-32-bytes-long");
    await assert.rejects(wrongCursorSigner.poll(result.cursor), /Cursor is invalid/);
  });
});

test("Muse Hook catch-up paginates and resumes from its last scanned row", async () => {
  await withMcpServer(async (mcpUrl, repository) => {
    repository.hookRows = Array.from({ length: 201 }, (_, index) => hookRow({
      eventId: `event-${index + 1}`,
      taskId: `task-${index + 1}`,
      streamSequence: String(index + 1),
      assignee: index % 2 === 0 ? "meme" : "mozuku",
    }));
    const url = new URL("/v1/hooks/muse/events", mcpUrl);
    const first = await fetch(url, { headers: { authorization: `Bearer ${hookToken}` } });
    const firstPage = await first.json() as { events: Array<{ eventId: string }>; cursor: string; hasMore: boolean };
    assert.equal(firstPage.events.length, 100);
    assert.equal(firstPage.hasMore, true);
    const second = await fetch(`${url}?cursor=${encodeURIComponent(firstPage.cursor)}`, { headers: { authorization: `Bearer ${hookToken}` } });
    const secondPage = await second.json() as { events: Array<{ eventId: string }>; hasMore: boolean };
    assert.equal(secondPage.events.length, 1);
    assert.equal(secondPage.events[0]?.eventId, "event-201");
    assert.equal(secondPage.hasMore, false);
  });
});

test("Muse Hook SSE sends catch-up batches, heartbeat, and a bounded end cursor", async () => {
  await withMcpServer(async (mcpUrl, repository) => {
    repository.hookRows = [hookRow({ eventId: "event-sse", taskId: "task-sse", streamSequence: "1" })];
    const url = new URL("/v1/hooks/muse/events/stream", mcpUrl);
    const response = await fetch(url, { headers: { authorization: `Bearer ${hookToken}`, accept: "text/event-stream" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.equal(response.headers.get("cache-control"), "no-store, no-transform");
    const body = await response.text();
    assert.match(body, /event: batch/);
    assert.match(body, /event-sse/);
    assert.match(body, /: heartbeat/);
    assert.match(body, /event: end/);
    assert.match(body, /max_duration/);
  }, { maxDurationMs: 55, pollIntervalMs: 5, heartbeatMs: 10 });
});

async function mcpPost(url: string, bodyValue: unknown, scopes: string[], accept = "application/json, text/event-stream", protocolVersion?: string): Promise<Response> {
  const body = Buffer.from(JSON.stringify(bodyValue));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const agentId = "mozuku";
  const ownerId = "descriptor-test-owner";
  const scopeText = scopes.join(" ");
  const allowedAgents = "mozuku";
  const path = new URL(url).pathname;
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const canonical = [timestamp, nonce, "POST", path, bodyHash, agentId, ownerId, scopeText, allowedAgents].join("\n");
  const signature = createHmac("sha256", testSecret).update(canonical).digest("hex");
  const headers = new Headers({
    "content-type": "application/json",
    accept,
    "x-agent-hub-agent": agentId,
    "x-agent-hub-owner": ownerId,
    "x-agent-hub-scopes": scopeText,
    "x-agent-hub-allowed-agents": allowedAgents,
    "x-agent-hub-timestamp": timestamp,
    "x-agent-hub-nonce": nonce,
    "x-agent-hub-signature": signature,
  });
  if (protocolVersion) headers.set("mcp-protocol-version", protocolVersion);
  return fetch(url, { method: "POST", headers, body });
}

test("MCP advertises all five OAuth-protected tools and serves read-only listing", async () => {
  await withMcpServer(async (url) => {
    const initialized = await mcpPost(url, {
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    }, ["tasks:read"]);
    assert.equal(initialized.status, 200);
    assert.equal(initialized.headers.get("mcp-protocol-version"), "2025-06-18");
    assert.equal((await initialized.json() as { result: { protocolVersion: string } }).result.protocolVersion, "2025-06-18");

    const notification = await mcpPost(url, { jsonrpc: "2.0", method: "notifications/initialized" }, ["tasks:read"]);
    assert.equal(notification.status, 202);

    const listed = await mcpPost(url, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, ["tasks:read"], undefined, "2025-06-18");
    assert.equal(listed.status, 200);
    const tools = (await listed.json() as { result: { tools: Array<Record<string, any>> } }).result.tools;
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["task_claim", "task_complete", "task_fail", "task_submit", "tasks_list"]);

    const expectedScopes: Record<string, string[]> = {
      tasks_list: ["tasks:read"],
      task_submit: ["tasks:read", "tasks:submit"],
      task_claim: ["tasks:read", "tasks:claim"],
      task_complete: ["tasks:read", "tasks:complete"],
      task_fail: ["tasks:read", "tasks:complete"],
    };
    const expectedAnnotations: Record<string, { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean }> = {
      tasks_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      task_submit: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      task_claim: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      task_complete: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      task_fail: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    };
    for (const tool of tools) {
      assert.deepEqual(tool.annotations, expectedAnnotations[tool.name], `${tool.name} annotations`);
      assert.deepEqual(tool._meta?.securitySchemes, [{ type: "oauth2", scopes: expectedScopes[tool.name] }]);
    }

    const called = await mcpPost(url, {
      jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "tasks_list", arguments: { limit: 1 } },
    }, ["tasks:read"], undefined, "2025-06-18");
    assert.equal(called.status, 200);
    const result = (await called.json() as { result: { isError?: boolean; content: Array<{ type: string; text?: string }> } }).result;
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(result.content[0]?.text ?? "null"), []);
  });
});

test("missing write scope returns the official tool-level OAuth challenge without a write", async () => {
  await withMcpServer(async (url, repository) => {
    const response = await mcpPost(url, {
      jsonrpc: "2.0", id: 4, method: "tools/call",
      params: { name: "task_submit", arguments: { input: { smoke: true }, idempotencyKey: "scope-test" } },
    }, ["tasks:read"]);
    assert.equal(response.status, 200);
    const result = (await response.json() as { result: { isError: boolean; _meta: Record<string, unknown> } }).result;
    assert.equal(result.isError, true);
    const challenges = result._meta["mcp/www_authenticate"] as string[];
    assert.equal(challenges.length, 1);
    assert.match(challenges[0] ?? "", /error="insufficient_scope"/);
    assert.match(challenges[0] ?? "", /error_description="[^"]+"/);
    assert.ok(challenges[0]?.includes(`resource_metadata="${metadataUrl}"`));
    assert.match(challenges[0] ?? "", /scope="tasks:read tasks:submit"/);
    assert.equal(repository.createCalls, 0);
  });
});

test("Streamable HTTP rejects requests that omit one required Accept media type", async () => {
  await withMcpServer(async (url) => {
    const response = await mcpPost(url, { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} }, ["tasks:read"], "application/json");
    assert.equal(response.status, 406);
    const body = await response.json() as { error: { message: string } };
    assert.match(body.error.message, /must accept both application\/json and text\/event-stream/);
  });
});
