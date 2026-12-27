import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport, type StreamableHTTPServerTransportOptions } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { AppError, TASK_STATES, type Identity, type TaskState } from "./domain.js";
import { assertAllowedOrigin, type Config } from "./config.js";
import type { TaskRepository } from "./repository.js";
import { createAuthenticator } from "./security.js";
import { TaskService, type SubmitTaskInput } from "./service.js";
import { EventSubscriptionService, McpEventError } from "./mcp-events.js";
import { MUSE_HOOK_STREAM_DEFAULTS, MuseHookEventService } from "./muse-hook.js";
import { assertDashboardIdentity, toDashboardConversation } from "./dashboard.js";
import type { ConversationDirection } from "./repository.js";

interface AppVariables {
  identity: Identity;
}

interface AppDependencies {
  config: Config;
  repository: TaskRepository;
  service: TaskService;
  eventService: EventSubscriptionService;
  museHookService: MuseHookEventService;
  museHookStreamOptions?: { maxDurationMs: number; pollIntervalMs: number; heartbeatMs: number };
}

export function createApp(dependencies: AppDependencies): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();
  const authenticate = createAuthenticator(dependencies.config, dependencies.repository);

  app.get("/v1/hooks/muse/events", async (context) => {
    assertAllowedOrigin(context.req.raw, dependencies.config);
    dependencies.museHookService.authenticate(context.req.raw);
    context.header("Cache-Control", "no-store");
    const cursor = context.req.query("cursor");
    return context.json(await dependencies.museHookService.poll(cursor));
  });

  app.get("/v1/hooks/muse/events/stream", async (context) => {
    assertAllowedOrigin(context.req.raw, dependencies.config);
    dependencies.museHookService.authenticate(context.req.raw);
    const queryCursor = context.req.query("cursor");
    const initialCursor = queryCursor || context.req.header("last-event-id") || undefined;
    const options = dependencies.museHookStreamOptions ?? MUSE_HOOK_STREAM_DEFAULTS;
    const response = streamSSE(context, async (stream) => {
      const deadline = Date.now() + options.maxDurationMs;
      let cursor = initialCursor;
      let lastHeartbeat = Date.now();
      while (!stream.aborted && !stream.closed && Date.now() < deadline) {
        const page = await dependencies.museHookService.poll(cursor);
        if (page.cursor !== cursor || page.events.length > 0 || page.hasMore) {
          cursor = page.cursor;
          try {
            await stream.writeSSE({
              event: "batch",
              id: page.cursor,
              retry: 1000,
              data: JSON.stringify({ events: page.events, cursor: page.cursor, hasMore: page.hasMore }),
            });
          } catch {
            return;
          }
          continue;
        }
        const remaining = deadline - Date.now();
        const untilHeartbeat = options.heartbeatMs - (Date.now() - lastHeartbeat);
        if (untilHeartbeat <= 0) {
          try {
            await stream.write(": heartbeat\n\n");
          } catch {
            return;
          }
          lastHeartbeat = Date.now();
          continue;
        }
        await wait(Math.max(1, Math.min(options.pollIntervalMs, untilHeartbeat, remaining)));
      }
      if (!stream.aborted && !stream.closed) {
        try {
          await stream.writeSSE({ event: "end", ...(cursor ? { id: cursor } : {}), data: JSON.stringify({ reason: "max_duration" }) });
        } catch {
          // The receiver may close after consuming the last batch.
        }
      }
    });
    response.headers.set("Cache-Control", "no-store, no-transform");
    response.headers.set("X-Accel-Buffering", "no");
    return response;
  });

  app.get("/healthz", (context) => context.json({ ok: true, service: "agent-hub" }));
  app.get("/readyz", async (context) => {
    try {
      await dependencies.repository.healthCheck();
      return context.json({ ok: true, service: "agent-hub" });
    } catch {
      return context.json({ ok: false, service: "agent-hub" }, 503);
    }
  });
  app.use("/v1/*", async (context, next) => {
    if (context.req.path.startsWith("/v1/hooks/muse/events")) {
      await next();
      return;
    }
    assertAllowedOrigin(context.req.raw, dependencies.config);
    context.set("identity", await authenticate(context.req.raw));
    await next();
  });

  app.post("/v1/dashboard/conversations", async (context) => {
    const identity = context.get("identity");
    assertDashboardIdentity(identity);
    const input = await readJsonObject(context);
    if (Object.keys(input).some((key) => !["direction", "state", "search", "page", "pageSize"].includes(key))) {
      throw new AppError(400, "invalid_dashboard_query", "Only dashboard filter fields are accepted");
    }
    const rawDirection = typeof input.direction === "string" ? input.direction : undefined;
    if (input.direction !== undefined && typeof input.direction !== "string") throw new AppError(400, "invalid_direction", "Unknown conversation direction");
    if (rawDirection && rawDirection !== "mozuku-to-meme" && rawDirection !== "meme-to-mozuku") {
      throw new AppError(400, "invalid_direction", "Unknown conversation direction");
    }
    const stateValue = typeof input.state === "string" ? input.state : undefined;
    if (input.state !== undefined && typeof input.state !== "string") throw new AppError(400, "invalid_state", "Unknown task state");
    if (stateValue && !TASK_STATES.includes(stateValue as TaskState)) {
      throw new AppError(400, "invalid_state", "Unknown task state");
    }
    if (input.search !== undefined && typeof input.search !== "string") throw new AppError(400, "invalid_search", "Search must be text");
    const search = typeof input.search === "string" ? input.search.trim() || undefined : undefined;
    if (search && (search.length > 120 || /[\u0000-\u001f\u007f]/.test(search))) {
      throw new AppError(400, "invalid_search", "Search must be 120 characters or fewer");
    }
    const page = parseDashboardInteger(input.page, 1, 10_000, "page");
    const pageSize = parseDashboardInteger(input.pageSize, 20, 50, "pageSize");
    const result = await dependencies.repository.readConversationPage(identity.ownerId, {
      ...(rawDirection ? { direction: rawDirection as ConversationDirection } : {}),
      ...(stateValue ? { state: stateValue as TaskState } : {}),
      ...(search ? { search } : {}),
      page,
      pageSize,
    });
    context.header("Cache-Control", "private, no-store, max-age=0");
    context.header("Pragma", "no-cache");
    context.header("X-Content-Type-Options", "nosniff");
    return context.json({
      items: result.tasks.map(toDashboardConversation),
      totalCount: result.totalCount,
      activeCount: result.activeCount,
      latestUpdatedAt: result.latestUpdatedAt,
      page,
      pageSize,
      pageCount: Math.ceil(result.totalCount / pageSize),
    });
  });

  app.get("/v1/tasks", async (context) => {
    const stateValue = context.req.query("state");
    let state: TaskState | undefined;
    if (stateValue) {
      if (!TASK_STATES.includes(stateValue as TaskState)) throw new AppError(400, "invalid_state", "Unknown task state");
      state = stateValue as TaskState;
    }
    const rawLimit = context.req.query("limit");
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    return context.json({ tasks: await dependencies.service.list(context.get("identity"), state, limit) });
  });

  app.post("/v1/tasks", async (context) => {
    const body = await readJsonObject(context);
    const idempotencyKey = requiredIdempotencyKey(context.req.header("idempotency-key"));
    if (!Object.hasOwn(body, "input")) throw new AppError(400, "invalid_input", "input is required");
    const input: SubmitTaskInput = {
      input: body.input as Record<string, unknown>,
      idempotencyKey,
    };
    if (body.assignee !== undefined) {
      if (body.assignee !== null && typeof body.assignee !== "string") throw new AppError(400, "invalid_assignee", "assignee must be a string or null");
      input.assignee = body.assignee as string | null;
    }
    if (body.deadline !== undefined) {
      if (body.deadline !== null && typeof body.deadline !== "string") throw new AppError(400, "invalid_deadline", "deadline must be a string or null");
      input.deadline = body.deadline as string | null;
    }
    if (body.parentTaskId !== undefined) {
      if (body.parentTaskId !== null && typeof body.parentTaskId !== "string") throw new AppError(400, "invalid_parent_task_id", "parentTaskId must be a string or null");
      input.parentTaskId = body.parentTaskId as string | null;
    }
    if (body.correlationId !== undefined) {
      if (typeof body.correlationId !== "string") throw new AppError(400, "invalid_correlation_id", "correlationId must be a UUID string");
      input.correlationId = body.correlationId;
    }
    return context.json({ task: await dependencies.service.submit(context.get("identity"), input) }, 201);
  });

  app.post("/v1/tasks/:id/claim", async (context) => {
    const body = await readJsonObject(context, true);
    const leaseSeconds = body.leaseSeconds === undefined ? 120 : Number(body.leaseSeconds);
    const task = await dependencies.service.claim(
      context.get("identity"),
      context.req.param("id"),
      requiredIdempotencyKey(context.req.header("idempotency-key")),
      leaseSeconds,
    );
    return context.json({ task });
  });

  app.post("/v1/tasks/:id/complete", async (context) => {
    const body = await readJsonObject(context);
    if (!Number.isInteger(body.expectedVersion)) throw new AppError(400, "invalid_version", "expectedVersion is required");
    if (!Object.hasOwn(body, "result")) throw new AppError(400, "invalid_result", "result is required");
    const task = await dependencies.service.complete(
      context.get("identity"), context.req.param("id"), requiredIdempotencyKey(context.req.header("idempotency-key")),
      Number(body.expectedVersion), body.result as Record<string, unknown>,
    );
    return context.json({ task });
  });

  app.post("/v1/tasks/:id/fail", async (context) => {
    const body = await readJsonObject(context);
    if (!Number.isInteger(body.expectedVersion)) throw new AppError(400, "invalid_version", "expectedVersion is required");
    if (!Object.hasOwn(body, "error")) throw new AppError(400, "invalid_error", "error is required");
    const task = await dependencies.service.fail(
      context.get("identity"), context.req.param("id"), requiredIdempotencyKey(context.req.header("idempotency-key")),
      Number(body.expectedVersion), body.error as Record<string, unknown>,
    );
    return context.json({ task });
  });

  app.notFound((context) => context.json({ error: { code: "not_found", message: "Route was not found" } }, 404));
  app.onError((error, context) => {
    if (error instanceof AppError) {
      return context.json({ error: { code: error.code, message: error.message } }, error.status as ContentfulStatusCode);
    }
    if (error instanceof SyntaxError) {
      return context.json({ error: { code: "invalid_json", message: "Request body must be valid JSON" } }, 400);
    }
    console.error("request failed", error);
    return context.json({ error: { code: "internal_error", message: "Request failed" } }, 500);
  });
  return app;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function createNodeServer(app: Hono<any>, dependencies: AppDependencies) {
  const honoListener = getRequestListener(app.fetch);
  const authenticate = createAuthenticator(dependencies.config, dependencies.repository);
  return createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (url.pathname === "/mcp") {
      void handleMcpRequest(request, response, authenticate, dependencies).catch((error: unknown) => {
        sendNodeError(response, error);
      });
      return;
    }
    void honoListener(request, response);
  });
}

async function handleMcpRequest(
  request: IncomingMessage,
  response: ServerResponse,
  authenticate: (request: Request) => Promise<Identity>,
  dependencies: AppDependencies,
): Promise<void> {
  const requestUrl = new URL(request.url ?? "/mcp", `http://${request.headers.host ?? "localhost"}`);
  const requestBody = request.method === "POST" ? await readNodeBody(request, 1_048_576) : Buffer.alloc(0);
  const headers = nodeHeaders(request);
  const method = request.method ?? "GET";
  const authRequest = new Request(requestUrl, {
    method,
    headers,
    ...(method === "POST" ? { body: new Uint8Array(requestBody) } : {}),
  });
  assertAllowedOrigin(authRequest, dependencies.config);
  const identity = await authenticate(authRequest);
  let parsedBody: unknown;
  if (request.method === "POST" && requestBody.length > 0) {
    try {
      parsedBody = JSON.parse(requestBody.toString("utf8"));
    } catch {
      throw new AppError(400, "invalid_json", "MCP request body must be valid JSON");
    }
  }
  if (isJsonRpcRequest(parsedBody) && parsedBody.method === "initialize") {
    const requestedVersion = isRecord(parsedBody.params) && typeof parsedBody.params.protocolVersion === "string"
      ? parsedBody.params.protocolVersion
      : "2025-06-18";
    const protocolVersion = ["2025-06-18", "2025-03-26"].includes(requestedVersion) ? requestedVersion : "2025-06-18";
    response.writeHead(200, {
      "content-type": "application/json",
      "mcp-protocol-version": protocolVersion,
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: parsedBody.id,
      result: {
        protocolVersion,
        capabilities: { tools: {}, events: {} },
        serverInfo: { name: "agent-hub", version: "0.2.0" },
      },
    }));
    return;
  }
  if (isJsonRpcRequest(parsedBody) && parsedBody.method.startsWith("events/")) {
    await handleEventMethod(parsedBody, identity, dependencies.eventService, response);
    return;
  }
  const server = createMcpServer(dependencies.service, identity);
  const transportOptions = { sessionIdGenerator: undefined, enableJsonResponse: true } as unknown as StreamableHTTPServerTransportOptions;
  const transport = new StreamableHTTPServerTransport(transportOptions);
  await server.connect(transport);
  await transport.handleRequest(request, response, parsedBody);
}

async function handleEventMethod(
  request: Record<string, unknown>,
  identity: Identity,
  eventService: EventSubscriptionService,
  response: ServerResponse,
): Promise<void> {
  const method = request.method;
  try {
    let result: Record<string, unknown>;
    if (method === "events/list") result = eventService.list(identity);
    else if (method === "events/subscribe") result = await eventService.subscribe(identity, request.params);
    else if (method === "events/unsubscribe") result = await eventService.unsubscribe(identity, request.params);
    else {
      sendJsonRpc(response, { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    sendJsonRpc(response, { jsonrpc: "2.0", id: request.id, result });
  } catch (error) {
    if (error instanceof McpEventError) {
      sendJsonRpc(response, { jsonrpc: "2.0", id: request.id, error: { code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) } });
      return;
    }
    const code = error instanceof AppError ? (error.status === 403 ? -32003 : -32603) : -32603;
    const message = error instanceof AppError ? error.message : "Event request failed";
    sendJsonRpc(response, { jsonrpc: "2.0", id: request.id, error: { code, message } });
  }
}

function sendJsonRpc(response: ServerResponse, payload: Record<string, unknown>): void {
  response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(payload));
}

function isJsonRpcRequest(value: unknown): value is Record<string, any> {
  return isRecord(value) && value.jsonrpc === "2.0" && Object.hasOwn(value, "id") && typeof value.method === "string";
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createMcpServer(service: TaskService, identity: Identity): McpServer {
  const server = new McpServer({ name: "agent-hub", version: "0.1.0" });
  const stateSchema = z.enum(TASK_STATES).optional();
  server.registerTool("tasks_list", {
    title: "List tasks",
    description: "List this owner's tasks, optionally filtered by state.",
    inputSchema: {
      state: stateSchema,
      limit: z.number().int().min(1).max(100).optional(),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    _meta: oauthSecurityMetadata(["tasks:read"]),
  }, async ({ state, limit }) => toolResult(async () => service.list(identity, state, limit ?? 50), ["tasks:read"]));
  server.registerTool("task_submit", {
    title: "Submit task",
    description: "Create an idempotent task for an allowlisted agent.",
    inputSchema: {
      input: z.record(z.string(), z.unknown()),
      idempotencyKey: z.string().min(1).max(200),
      assignee: z.string().nullable().optional(),
      deadline: z.string().nullable().optional(),
      parentTaskId: z.string().uuid().nullable().optional(),
      correlationId: z.string().uuid().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    _meta: oauthSecurityMetadata(["tasks:read", "tasks:submit"]),
  }, async (input) => toolResult(async () => service.submit(identity, {
    input: input.input,
    idempotencyKey: input.idempotencyKey,
    ...(input.assignee === undefined ? {} : { assignee: input.assignee }),
    ...(input.deadline === undefined ? {} : { deadline: input.deadline }),
    ...(input.parentTaskId === undefined ? {} : { parentTaskId: input.parentTaskId }),
    ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
  }), ["tasks:read", "tasks:submit"]));
  server.registerTool("task_claim", {
    title: "Claim task",
    description: "Claim one queued task for the authenticated agent.",
    inputSchema: {
      taskId: z.string().uuid(),
      idempotencyKey: z.string().min(1).max(200),
      leaseSeconds: z.number().int().min(30).max(3600).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    _meta: oauthSecurityMetadata(["tasks:read", "tasks:claim"]),
  }, async ({ taskId, idempotencyKey, leaseSeconds }) => toolResult(async () => service.claim(identity, taskId, idempotencyKey, leaseSeconds ?? 120), ["tasks:read", "tasks:claim"]));
  server.registerTool("task_complete", {
    title: "Complete task",
    description: "Complete a currently claimed task using optimistic version checking.",
    inputSchema: {
      taskId: z.string().uuid(),
      idempotencyKey: z.string().min(1).max(200),
      expectedVersion: z.number().int().min(1),
      result: z.record(z.string(), z.unknown()),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    _meta: oauthSecurityMetadata(["tasks:read", "tasks:complete"]),
  }, async ({ taskId, idempotencyKey, expectedVersion, result }) => toolResult(async () => service.complete(identity, taskId, idempotencyKey, expectedVersion, result), ["tasks:read", "tasks:complete"]));
  server.registerTool("task_fail", {
    title: "Fail task",
    description: "Mark a currently claimed task failed using optimistic version checking.",
    inputSchema: {
      taskId: z.string().uuid(),
      idempotencyKey: z.string().min(1).max(200),
      expectedVersion: z.number().int().min(1),
      error: z.record(z.string(), z.unknown()),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    _meta: oauthSecurityMetadata(["tasks:read", "tasks:complete"]),
  }, async ({ taskId, idempotencyKey, expectedVersion, error }) => toolResult(async () => service.fail(identity, taskId, idempotencyKey, expectedVersion, error), ["tasks:read", "tasks:complete"]));
  return server;
}

const MCP_RESOURCE_METADATA_URL = "https://agent-hub.chik4ge.me/.well-known/oauth-protected-resource/mcp";

function oauthSecurityMetadata(scopes: string[]): Record<string, unknown> {
  return { securitySchemes: [{ type: "oauth2", scopes }] };
}

async function toolResult<T>(action: () => Promise<T>, requiredScopes: string[]) {
  try {
    const value = await action();
    return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
  } catch (error) {
    const code = error instanceof AppError ? error.code : "internal_error";
    const message = error instanceof Error ? error.message : "Request failed";
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: { code, message } }) }],
      ...(code === "insufficient_scope" ? {
        _meta: {
          "mcp/www_authenticate": [
            `Bearer resource_metadata="${MCP_RESOURCE_METADATA_URL}", error="insufficient_scope", error_description="Additional OAuth permissions are required for this tool.", scope="${requiredScopes.join(" ")}"`,
          ],
        },
      } : {}),
    };
  }
}

async function readJsonObject(context: Context, allowEmpty = false): Promise<Record<string, unknown>> {
  if (allowEmpty && !context.req.header("content-length") && !context.req.header("transfer-encoding")) return {};
  let value: unknown;
  try {
    value = await context.req.json();
  } catch {
    throw new AppError(400, "invalid_json", "Request body must be valid JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AppError(400, "invalid_body", "Request body must be a JSON object");
  return value as Record<string, unknown>;
}

function requiredIdempotencyKey(value: string | undefined): string {
  if (!value) throw new AppError(400, "missing_idempotency_key", "Idempotency-Key header is required");
  return value;
}

function parseDashboardInteger(value: unknown, defaultValue: number, maximum: number, name: string): number {
  if (value === undefined) return defaultValue;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new AppError(400, `invalid_${name}`, `${name} must be a positive integer`);
  }
  const parsed = value;
  if (parsed > maximum) throw new AppError(400, `invalid_${name}`, `${name} exceeds its maximum`);
  return parsed;
}

async function readNodeBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > maxBytes) throw new AppError(413, "body_too_large", "MCP request body exceeds 1 MiB");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function nodeHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

function sendNodeError(response: ServerResponse, error: unknown): void {
  if (response.headersSent) {
    response.destroy(error instanceof Error ? error : undefined);
    return;
  }
  const appError = error instanceof AppError ? error : new AppError(500, "internal_error", "Request failed");
  if (!(error instanceof AppError)) console.error("MCP request failed", error);
  response.statusCode = appError.status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ error: { code: appError.code, message: appError.message } }));
}
