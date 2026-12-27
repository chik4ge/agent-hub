import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import type { Identity, JsonObject, TaskState } from "../src/domain.js";
import type { EventDeliveryRecord, EventRepository, EventSubscriptionRecord, TaskLifecycleEvent } from "../src/event-repository.js";
import { deterministicSubscriptionId, EventSubscriptionService, matchesTaskEventFilters, McpEventError, taskEventEnvelope } from "../src/mcp-events.js";
import { createWebhookHeaders, isPublicAddress, validateWebhookSecret, validateWebhookUrl } from "../src/webhooks.js";

const identity: Identity = {
  agentId: "meme",
  ownerId: "local",
  scopes: ["tasks:read"],
  allowedAgents: ["meme", "mozuku", "pi"],
};

class MemoryEventRepository implements EventRepository {
  readonly tasks = new Set(["00000000-0000-4000-8000-000000000001"]);
  readonly subscriptions = new Map<string, EventSubscriptionRecord>();
  readonly deliveries = new Map<string, TaskLifecycleEvent>();

  async taskBelongsToOwner(_ownerId: string, taskId: string): Promise<boolean> {
    return this.tasks.has(taskId);
  }
  async upsertSubscription(subscription: EventSubscriptionRecord): Promise<void> {
    this.subscriptions.set(subscription.id, subscription);
  }
  async unsubscribe(ownerId: string, agentId: string, subscriptionId: string): Promise<boolean> {
    const subscription = this.subscriptions.get(subscriptionId);
    return Boolean(subscription && subscription.ownerId === ownerId && subscription.agentId === agentId);
  }
  async enqueueDeliveries(event: TaskLifecycleEvent): Promise<number> {
    let inserted = 0;
    for (const subscription of this.subscriptions.values()) {
      if (subscription.ownerId !== event.ownerId || subscription.eventName !== "task.changed"
        || !matchesTaskEventFilters(subscription.filters, event)) continue;
      const key = `${event.id}:${subscription.id}`;
      if (this.deliveries.has(key)) continue;
      this.deliveries.set(key, event);
      inserted++;
    }
    return inserted;
  }
  async claimDeliveries(_workerId: string, _limit: number): Promise<EventDeliveryRecord[]> { return []; }
  async markDeliveryComplete(_deliveryId: string, _workerId: string): Promise<void> {}
  async retryDelivery(_deliveryId: string, _workerId: string, _delayMs: number): Promise<void> {}
  async deactivateSubscription(_subscriptionId: string): Promise<void> {}
}

test("MCP Event subscriptions verify callback before persisting encrypted secret", async () => {
  const repository = new MemoryEventRepository();
  const signingSecret = `whsec_${randomBytes(32).toString("base64")}`;
  let verificationCalls = 0;
  const service = new EventSubscriptionService(repository, "event-encryption-key-0123456789abcdef", async (subscription) => {
    verificationCalls++;
    assert.equal(subscription.url, "https://events.example.com/mcp/callback");
    assert.equal(subscription.secret, signingSecret);
  });
  const result = await service.subscribe(identity, {
    name: "task.changed",
    arguments: { taskId: "00000000-0000-4000-8000-000000000001", states: ["completed"] },
    delivery: { mode: "webhook", url: "https://events.example.com/mcp/callback", secret: signingSecret },
  });
  const subscription = repository.subscriptions.get(String(result.id));
  assert.ok(subscription);
  assert.equal(verificationCalls, 1);
  assert.notEqual(subscription.secretCiphertext, signingSecret);
  assert.match(String(result.refreshBefore), /^\d{4}-/);
  assert.equal(result.cursor, null);
});

test("MCP Event subscriptions reject callbacks that fail the challenge", async () => {
  const repository = new MemoryEventRepository();
  const service = new EventSubscriptionService(repository, "event-encryption-key-0123456789abcdef", async () => {
    throw new Error("challenge mismatch");
  });
  await assert.rejects(service.subscribe(identity, {
    name: "task.changed",
    arguments: {},
    delivery: { mode: "webhook", url: "https://events.example.com/callback", secret: `whsec_${randomBytes(24).toString("base64")}` },
  }), (error: unknown) => error instanceof McpEventError && error.code === -32015 && error.data?.reason === "challenge_failed");
  assert.equal(repository.subscriptions.size, 0);
});

test("MCP Event callback input enforces HTTPS, webhook key size and task ownership", async () => {
  assert.throws(() => validateWebhookUrl("http://events.example.com/callback"));
  assert.throws(() => validateWebhookUrl("https://user:pass@events.example.com/callback"));
  assert.throws(() => validateWebhookSecret(`whsec_${randomBytes(16).toString("base64")}`));
  const repository = new MemoryEventRepository();
  const service = new EventSubscriptionService(repository, "event-encryption-key-0123456789abcdef", async () => {});
  await assert.rejects(service.subscribe(identity, {
    name: "task.changed",
    arguments: { taskId: "00000000-0000-4000-8000-000000000002" },
    delivery: { mode: "webhook", url: "https://events.example.com/callback", secret: `whsec_${randomBytes(24).toString("base64")}` },
  }), (error: unknown) => error instanceof McpEventError && error.code === -32602);
});

test("Webhook signatures cover the exact event ID, timestamp and body", () => {
  const secret = `whsec_${randomBytes(32).toString("base64")}`;
  const body = JSON.stringify({ eventId: "event-1", data: { state: "completed" } });
  const headers = createWebhookHeaders({ id: "sub-1", url: "https://events.example.com", secret }, "event-1", body, 1_800_000_000);
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = createHmac("sha256", key).update(`event-1.1800000000.${body}`).digest("base64");
  assert.equal(headers.get("webhook-signature"), `v1,${expected}`);
  assert.equal(headers.get("x-mcp-subscription-id"), "sub-1");
});

test("Webhook destination checks reject private and reserved IPs", () => {
  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "::1", "fd00::1"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test("Task event payload excludes task contents and subscription IDs are canonical", () => {
  const event: TaskLifecycleEvent = {
    id: "00000000-0000-4000-8000-000000000003",
    type: "task.completed",
    taskId: "00000000-0000-4000-8000-000000000001",
    ownerId: "local",
    origin: "owner",
    assignee: "meme",
    actor: "meme",
    state: "completed" satisfies TaskState,
    version: 3,
    parentTaskId: null,
    correlationId: "00000000-0000-4000-8000-000000000004",
    occurredAt: new Date().toISOString(),
    input: { private: "never included" },
    result: { private: "never included" },
  };
  const envelope = taskEventEnvelope(event);
  assert.equal(envelope.name, "task.changed");
  assert.equal("input" in envelope.data, false);
  assert.equal("result" in envelope.data, false);
  const first = deterministicSubscriptionId(identity, "https://events.example.com", { states: ["completed"], taskId: event.taskId });
  const second = deterministicSubscriptionId(identity, "https://events.example.com", { taskId: event.taskId, states: ["completed"] });
  assert.equal(first, second);
});

test("MCP Event methods require the read scope", () => {
  const repository = new MemoryEventRepository();
  const service = new EventSubscriptionService(repository, "event-encryption-key-0123456789abcdef", async () => {});
  assert.throws(() => service.list({ ...identity, scopes: [] }));
});

test("task.changed filters exactly by allowed assignee and queued state with idempotent enqueue", async () => {
  const repository = new MemoryEventRepository();
  const mozuku: Identity = { agentId: "mozuku", ownerId: "local", scopes: ["tasks:read"], allowedAgents: ["mozuku"] };
  const signingSecret = `whsec_${randomBytes(32).toString("base64")}`;
  const service = new EventSubscriptionService(repository, "event-encryption-key-0123456789abcdef", async () => {});
  const result = await service.subscribe(mozuku, {
    name: "task.changed",
    arguments: { assignee: "mozuku", states: ["queued"] },
    delivery: { mode: "webhook", url: "https://events.example.com/mozuku", secret: signingSecret },
  });
  const subscription = repository.subscriptions.get(String(result.id));
  assert.ok(subscription);
  assert.deepEqual(subscription.filters, { assignee: "mozuku", states: ["queued"] });

  const queuedForMozuku: TaskLifecycleEvent = {
    id: "00000000-0000-4000-8000-000000000010",
    type: "task.created",
    taskId: "00000000-0000-4000-8000-000000000001",
    ownerId: "local",
    origin: "meme",
    assignee: "mozuku",
    actor: "meme",
    state: "queued",
    version: 1,
    parentTaskId: null,
    correlationId: "00000000-0000-4000-8000-000000000011",
    occurredAt: new Date().toISOString(),
  };
  const queuedForMeme = { ...queuedForMozuku, id: "00000000-0000-4000-8000-000000000012", assignee: "meme" };
  const mozukuClaimed = { ...queuedForMozuku, id: "00000000-0000-4000-8000-000000000013", type: "task.claimed", actor: "mozuku", state: "claimed" as const, version: 2 };
  const mozukuCompleted = { ...queuedForMozuku, id: "00000000-0000-4000-8000-000000000014", type: "task.completed", actor: "mozuku", state: "completed" as const, version: 3 };

  assert.equal(await service.enqueue(queuedForMozuku), 1);
  assert.equal(await service.enqueue(queuedForMozuku), 0);
  assert.equal(await service.enqueue(queuedForMeme), 0);
  assert.equal(await service.enqueue(mozukuClaimed), 0);
  assert.equal(await service.enqueue(mozukuCompleted), 0);
  assert.equal(repository.deliveries.size, 1);
});

test("task.changed assignee filters cannot target an agent outside the caller allowlist", async () => {
  const repository = new MemoryEventRepository();
  const mozuku: Identity = { agentId: "mozuku", ownerId: "local", scopes: ["tasks:read"], allowedAgents: ["mozuku"] };
  const service = new EventSubscriptionService(repository, "event-encryption-key-0123456789abcdef", async () => {});
  await assert.rejects(service.subscribe(mozuku, {
    name: "task.changed",
    arguments: { assignee: "meme" },
    delivery: { mode: "webhook", url: "https://events.example.com/mozuku", secret: `whsec_${randomBytes(32).toString("base64")}` },
  }), (error: unknown) => error instanceof McpEventError && error.code === -32602);
  assert.equal(repository.subscriptions.size, 0);
});
