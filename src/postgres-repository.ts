import { randomUUID } from "node:crypto";
import postgres, { type Sql, type TransactionSql } from "postgres";
import { AppError, type JsonObject, type Task, type TaskState } from "./domain.js";
import type { ConversationPage, ConversationPageQuery, CreateTaskRecord, OutboxEntry, TaskEventStreamPage, TaskRepository } from "./repository.js";

type TaskRow = {
  id: string;
  owner_id: string;
  origin: string;
  assignee: string | null;
  state: TaskState;
  input: JsonObject | string;
  result: JsonObject | string | null;
  error: JsonObject | string | null;
  deadline: Date | string | null;
  claimed_by: string | null;
  lease_until: Date | string | null;
  claim_key: string | null;
  terminal_key: string | null;
  terminal_actor: string | null;
  idempotency_key: string;
  request_hash: string;
  parent_task_id: string | null;
  correlation_id: string;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
};

const taskSelect = "id, owner_id, origin, assignee, state, input, result, error, deadline, claimed_by, lease_until, claim_key, terminal_key, terminal_actor, idempotency_key, request_hash, parent_task_id, correlation_id, version, created_at, updated_at";

export class PostgresTaskRepository implements TaskRepository {
  private lastNonceCleanupAt = 0;

  constructor(private readonly sql: Sql, private readonly topic: string) {}

  async healthCheck(): Promise<void> {
    await this.sql`SELECT 1`;
  }

  async createTask(task: CreateTaskRecord): Promise<Task> {
    return this.sql.begin(async (tx) => {
      if (task.parentTaskId) {
        const lineage = await tx<{
          origin: string;
          assignee: string | null;
          parent_task_id: string | null;
          depth: number;
        }[]>`
          WITH RECURSIVE parent_chain AS (
            SELECT origin, assignee, parent_task_id, 0 AS depth
            FROM tasks WHERE id = ${task.parentTaskId} AND owner_id = ${task.ownerId}
            UNION ALL
            SELECT parent.origin, parent.assignee, parent.parent_task_id, child.depth + 1
            FROM tasks AS parent
            JOIN parent_chain AS child ON parent.id = child.parent_task_id
            WHERE child.depth < 8 AND parent.owner_id = ${task.ownerId}
          )
          SELECT origin, assignee, parent_task_id, depth FROM parent_chain
        `;
        if (lineage.length === 0) throw new AppError(404, "parent_task_not_found", "Parent task was not found for this owner");
        if (lineage.some((ancestor) => ancestor.depth === 8 && ancestor.parent_task_id !== null)) {
          throw new AppError(409, "task_chain_too_deep", "Task parent chain cannot exceed eight levels");
        }
        if (task.assignee && (task.assignee === task.origin || lineage.some((ancestor) => ancestor.origin === task.assignee || ancestor.assignee === task.assignee))) {
          throw new AppError(409, "delegation_loop", "Task assignment would route back into its parent chain");
        }
      }
      const taskId = randomUUID();
      const [created] = await tx<TaskRow[]>`
        INSERT INTO tasks (
          id, owner_id, origin, assignee, state, input, deadline,
          idempotency_key, request_hash, parent_task_id, correlation_id
        ) VALUES (
          ${taskId}, ${task.ownerId}, ${task.origin}, ${task.assignee}, 'queued',
          ${JSON.stringify(task.input)}::jsonb, ${task.deadline}, ${task.idempotencyKey},
          ${task.requestHash}, ${task.parentTaskId}, ${task.correlationId}
        )
        ON CONFLICT (owner_id, origin, idempotency_key) DO NOTHING
        RETURNING ${tx.unsafe(taskSelect)}
      `;
      if (created) {
        const result = toTask(created);
        await this.appendEvent(tx, result, "task.created", task.origin);
        return result;
      }
      const [existing] = await tx<TaskRow[]>`
        SELECT ${tx.unsafe(taskSelect)} FROM tasks
        WHERE owner_id = ${task.ownerId} AND origin = ${task.origin} AND idempotency_key = ${task.idempotencyKey}
        FOR UPDATE
      `;
      if (!existing) throw new AppError(409, "idempotency_conflict", "The idempotency key is already in use");
      if (existing.request_hash !== task.requestHash) {
        throw new AppError(409, "idempotency_conflict", "The idempotency key was already used with a different request");
      }
      return toTask(existing);
    });
  }

  async listTasks(ownerId: string, state: TaskState | undefined, limit: number): Promise<Task[]> {
    const rows = await this.sql<TaskRow[]>`
      SELECT ${this.sql.unsafe(taskSelect)} FROM tasks
      WHERE owner_id = ${ownerId} AND (${state ?? null}::text IS NULL OR state = ${state ?? null})
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit}
    `;
    return rows.map(toTask);
  }

  async claimTask(ownerId: string, taskId: string, agentId: string, claimKey: string, leaseSeconds: number): Promise<Task | null> {
    return this.sql.begin(async (tx) => {
      const [found] = await tx<TaskRow[]>`
        SELECT ${tx.unsafe(taskSelect)} FROM tasks WHERE id = ${taskId} AND owner_id = ${ownerId} FOR UPDATE
      `;
      if (!found) return null;
      let row = found;
      let task = toTask(row);
      const now = Date.now();

      if (task.deadline && Date.parse(task.deadline) <= now && task.state !== "completed" && task.state !== "failed" && task.state !== "expired") {
        row = await this.transitionToExpired(tx, row, agentId);
        return toTask(row);
      }
      if (task.state === "claimed" && row.claimed_by === agentId && row.claim_key === claimKey && row.lease_until && asMillis(row.lease_until) > now) {
        return task;
      }
      if (task.state === "claimed" && (!row.lease_until || asMillis(row.lease_until) <= now)) {
        const [requeued] = await tx<TaskRow[]>`
          UPDATE tasks SET state = 'queued', claimed_by = NULL, lease_until = NULL, claim_key = NULL,
            version = version + 1, updated_at = now()
          WHERE id = ${taskId} RETURNING ${tx.unsafe(taskSelect)}
        `;
        if (!requeued) throw new AppError(409, "claim_race", "Task changed while claiming");
        row = requeued;
        task = toTask(row);
        await this.appendEvent(tx, task, "task.lease_expired", agentId);
      }
      if (task.state !== "queued") return task;
      if (row.assignee && row.assignee !== agentId) {
        throw new AppError(409, "assigned_to_other_agent", "Task is assigned to a different agent");
      }
      const [claimed] = await tx<TaskRow[]>`
        UPDATE tasks SET state = 'claimed', claimed_by = ${agentId},
          lease_until = now() + (${leaseSeconds} * interval '1 second'), claim_key = ${claimKey},
          version = version + 1, updated_at = now()
        WHERE id = ${taskId} AND owner_id = ${ownerId}
        RETURNING ${tx.unsafe(taskSelect)}
      `;
      if (!claimed) throw new AppError(409, "claim_race", "Task changed while claiming");
      const result = toTask(claimed);
      await this.appendEvent(tx, result, "task.claimed", agentId);
      return result;
    });
  }

  async completeTask(ownerId: string, taskId: string, agentId: string, key: string, expectedVersion: number, result: JsonObject): Promise<Task | null> {
    return this.finishTask(ownerId, taskId, agentId, key, expectedVersion, "completed", result);
  }

  async failTask(ownerId: string, taskId: string, agentId: string, key: string, expectedVersion: number, error: JsonObject): Promise<Task | null> {
    return this.finishTask(ownerId, taskId, agentId, key, expectedVersion, "failed", error);
  }

  private async finishTask(
    ownerId: string,
    taskId: string,
    agentId: string,
    key: string,
    expectedVersion: number,
    nextState: "completed" | "failed",
    value: JsonObject,
  ): Promise<Task | null> {
    return this.sql.begin(async (tx) => {
      const [found] = await tx<TaskRow[]>`
        SELECT ${tx.unsafe(taskSelect)} FROM tasks WHERE id = ${taskId} AND owner_id = ${ownerId} FOR UPDATE
      `;
      if (!found) return null;
      const task = toTask(found);
      if (task.state === nextState && found.terminal_key === key && found.terminal_actor === agentId) return task;
      if (task.state === nextState) throw new AppError(409, "idempotency_conflict", "A different terminal operation already completed for this task");
      if (task.state !== "claimed") return task;
      if (found.claimed_by !== agentId) throw new AppError(403, "not_claim_holder", "Only the current claim holder can finish this task");
      if (found.version !== expectedVersion) throw new AppError(409, "version_conflict", "Task version changed; fetch the task and retry");
      if (found.lease_until && asMillis(found.lease_until) <= Date.now()) {
        const [requeued] = await tx<TaskRow[]>`
          UPDATE tasks SET state = 'queued', claimed_by = NULL, lease_until = NULL, claim_key = NULL,
            version = version + 1, updated_at = now()
          WHERE id = ${taskId} RETURNING ${tx.unsafe(taskSelect)}
        `;
        if (!requeued) throw new AppError(409, "task_changed", "Task changed while finishing");
        await this.appendEvent(tx, toTask(requeued), "task.lease_expired", agentId);
        return toTask(requeued);
      }
      if (task.deadline && Date.parse(task.deadline) <= Date.now()) {
        const expired = await this.transitionToExpired(tx, found, agentId);
        return toTask(expired);
      }
      const payloadField = nextState === "completed" ? "result" : "error";
      const eventType = nextState === "completed" ? "task.completed" : "task.failed";
      const [updated] = await tx<TaskRow[]>`
        UPDATE tasks SET state = ${nextState}, ${tx.unsafe(payloadField)} = ${JSON.stringify(value)}::jsonb,
          terminal_key = ${key}, terminal_actor = ${agentId}, version = version + 1, updated_at = now()
        WHERE id = ${taskId} AND owner_id = ${ownerId}
        RETURNING ${tx.unsafe(taskSelect)}
      `;
      if (!updated) throw new AppError(409, "task_changed", "Task changed while finishing");
      const completed = toTask(updated);
      await this.appendEvent(tx, completed, eventType, agentId);
      return completed;
    });
  }

  private async transitionToExpired(tx: TransactionSql, row: TaskRow, actor: string): Promise<TaskRow> {
    const [expired] = await tx<TaskRow[]>`
      UPDATE tasks SET state = 'expired', claimed_by = NULL, lease_until = NULL, claim_key = NULL,
        version = version + 1, updated_at = now()
      WHERE id = ${row.id}
      RETURNING ${tx.unsafe(taskSelect)}
    `;
    if (!expired) throw new AppError(409, "task_changed", "Task changed while expiring");
    await this.appendEvent(tx, toTask(expired), "task.expired", actor);
    return expired;
  }

  async consumeAuthNonce(nonce: string, expiresAt: Date): Promise<boolean> {
    const now = Date.now();
    if (now - this.lastNonceCleanupAt >= 60_000) {
      this.lastNonceCleanupAt = now;
      await this.sql`DELETE FROM auth_nonces WHERE expires_at < now()`;
    }
    try {
      await this.sql`INSERT INTO auth_nonces (nonce, expires_at) VALUES (${nonce}, ${expiresAt})`;
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async claimOutbox(workerId: string, limit: number): Promise<OutboxEntry[]> {
    const rows = await this.sql.begin(async (tx) => tx<{
      id: string;
      task_id: string;
      topic: string;
      payload: JsonObject | string;
      attempts: number;
    }[]>`
      WITH picked AS (
        SELECT id FROM outbox_events
        WHERE published_at IS NULL AND available_at <= now()
          AND (lease_until IS NULL OR lease_until < now())
        ORDER BY created_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT ${limit}
      )
      UPDATE outbox_events AS event
      SET lease_owner = ${workerId}, lease_until = now() + interval '30 seconds', attempts = event.attempts + 1
      FROM picked WHERE event.id = picked.id
      RETURNING event.id, event.task_id, event.topic, event.payload, event.attempts
    `);
    return rows.map((row) => ({ id: row.id, taskId: row.task_id, topic: row.topic, payload: asJsonObject(row.payload), attempts: row.attempts }));
  }

  async markOutboxPublished(eventId: string, workerId: string): Promise<void> {
    await this.sql`
      UPDATE outbox_events SET published_at = now(), lease_owner = NULL, lease_until = NULL
      WHERE id = ${eventId} AND lease_owner = ${workerId} AND published_at IS NULL
    `;
  }

  async retryOutbox(eventId: string, workerId: string, delayMs: number): Promise<void> {
    await this.sql`
      UPDATE outbox_events SET available_at = now() + (${delayMs} * interval '1 millisecond'),
        lease_owner = NULL, lease_until = NULL
      WHERE id = ${eventId} AND lease_owner = ${workerId} AND published_at IS NULL
    `;
  }

  async readTaskEventPage(ownerId: string, afterSequence: string, limit: number): Promise<TaskEventStreamPage> {
    const rows = await this.sql<{
      id: string;
      task_id: string;
      state: TaskState;
      assignee: string | null;
      task_version: number;
      occurred_at: Date | string;
      event_seq: string;
    }[]>`
      SELECT id, task_id,
        CASE WHEN jsonb_typeof(payload) = 'string' THEN ((payload #>> '{}')::jsonb)->>'state' ELSE payload->>'state' END AS state,
        CASE WHEN jsonb_typeof(payload) = 'string' THEN ((payload #>> '{}')::jsonb)->>'assignee' ELSE payload->>'assignee' END AS assignee,
        task_version, occurred_at, owner_sequence::text AS event_seq
      FROM task_events
      WHERE owner_id = ${ownerId} AND owner_sequence > ${afterSequence}::bigint
      ORDER BY owner_sequence
      LIMIT ${limit + 1}
    `;
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const nextSequence = pageRows.at(-1)?.event_seq ?? afterSequence;
    return {
      rows: pageRows.map((row) => ({
        eventId: row.id,
        taskId: row.task_id,
        state: row.state,
        assignee: row.assignee,
        version: row.task_version,
        occurredAt: asDate(row.occurred_at).toISOString(),
        streamSequence: row.event_seq,
      })),
      nextSequence,
      hasMore,
    };
  }

  async readConversationPage(ownerId: string, query: ConversationPageQuery): Promise<ConversationPage> {
    const offset = (query.page - 1) * query.pageSize;
    const direction = query.direction ?? null;
    const state = query.state ?? null;
    const search = query.search?.trim() || null;
    const rows = await this.sql<{
      id: string | null;
      origin: string | null;
      assignee: string | null;
      state: TaskState | null;
      input: JsonObject | string | null;
      result: JsonObject | string | null;
      error: JsonObject | string | null;
      created_at: Date | string | null;
      updated_at: Date | string | null;
      response_at: Date | string | null;
      total_count: number;
      active_count: number;
      latest_updated_at: Date | string | null;
    }[]>`
      WITH conversations AS MATERIALIZED (
        SELECT t.id, t.origin, t.assignee, t.state, t.input, t.result, t.error,
          t.created_at, t.updated_at,
          (SELECT max(e.occurred_at) FROM task_events AS e
            WHERE e.task_id = t.id AND e.event_type IN ('task.completed', 'task.failed')) AS response_at
        FROM tasks AS t
        WHERE t.owner_id = ${ownerId}
          AND ((t.origin = 'mozuku' AND t.assignee = 'meme')
            OR (t.origin = 'meme' AND t.assignee = 'mozuku'))
      ), filtered AS MATERIALIZED (
        SELECT * FROM conversations
        WHERE (${direction}::text IS NULL
            OR (${direction} = 'mozuku-to-meme' AND origin = 'mozuku')
            OR (${direction} = 'meme-to-mozuku' AND origin = 'meme'))
          AND (${state}::text IS NULL OR state = ${state}::text)
          AND (${search}::text IS NULL OR strpos(lower(input::text || ' ' || coalesce(result::text, '') || ' ' || coalesce(error::text, '')), lower(${search}::text)) > 0)
      ), summary AS (
        SELECT (SELECT count(*)::int FROM filtered) AS total_count,
          (SELECT count(*)::int FROM conversations WHERE state IN ('queued', 'claimed')) AS active_count,
          (SELECT max(updated_at) FROM conversations) AS latest_updated_at
      )
      SELECT page.id, page.origin, page.assignee, page.state, page.input, page.result, page.error,
        page.created_at, page.updated_at, page.response_at,
        summary.total_count, summary.active_count, summary.latest_updated_at
      FROM summary
      LEFT JOIN LATERAL (
        SELECT * FROM filtered ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT ${query.pageSize} OFFSET ${offset}
      ) AS page ON true
    `;
    const metadata = rows[0];
    if (!metadata) throw new Error("Dashboard query did not return summary metadata");
    const tasks = rows.flatMap((row) => {
      if (!row.id || !row.origin || !row.assignee || !row.state || row.created_at === null || row.updated_at === null) return [];
      return [{
        id: row.id,
        origin: row.origin,
        assignee: row.assignee,
        state: row.state,
        input: asJsonObject(row.input ?? {}),
        result: row.result === null ? null : asJsonObject(row.result),
        error: row.error === null ? null : asJsonObject(row.error),
        createdAt: asDate(row.created_at).toISOString(),
        updatedAt: asDate(row.updated_at).toISOString(),
        responseAt: row.response_at === null ? null : asDate(row.response_at).toISOString(),
      }];
    });
    return {
      tasks,
      totalCount: Number(metadata.total_count),
      activeCount: Number(metadata.active_count),
      latestUpdatedAt: metadata.latest_updated_at === null ? null : asDate(metadata.latest_updated_at).toISOString(),
    };
  }

  private async appendEvent(tx: TransactionSql, task: Task, eventType: string, actor: string): Promise<void> {
    // Hold the owner-scoped stream append lock until commit. This makes sequence
    // values a safe replay order even when task transactions finish close together.
    await tx`SELECT pg_advisory_xact_lock(hashtext('agent-hub-task-events'), hashtext(${task.ownerId}))`;
    const event = {
      id: randomUUID(),
      type: eventType,
      taskId: task.id,
      ownerId: task.ownerId,
      origin: task.origin,
      assignee: task.assignee,
      actor,
      state: task.state,
      version: task.version,
      parentTaskId: task.parentTaskId,
      correlationId: task.correlationId,
      occurredAt: new Date().toISOString(),
    } satisfies JsonObject;
    const [counter] = await tx<{ last_sequence: string }[]>`
      INSERT INTO task_event_stream_counters (owner_id, last_sequence)
      VALUES (${task.ownerId}, 1)
      ON CONFLICT (owner_id) DO UPDATE SET last_sequence = task_event_stream_counters.last_sequence + 1
      RETURNING last_sequence::text AS last_sequence
    `;
    if (!counter) throw new Error("Failed to allocate owner event sequence");
    await tx`
      INSERT INTO task_events (id, task_id, owner_id, event_type, actor, task_version, payload, owner_sequence)
      VALUES (${event.id as string}, ${task.id}, ${task.ownerId}, ${eventType}, ${actor}, ${task.version}, ${JSON.stringify(event)}::jsonb, ${counter.last_sequence}::bigint)
    `;
    await tx`
      INSERT INTO outbox_events (id, task_id, topic, payload)
      VALUES (${event.id as string}, ${task.id}, ${this.topic}, ${JSON.stringify(event)}::jsonb)
    `;
  }
}

export function createSql(databaseUrl: string): Sql {
  return postgres(databaseUrl, { max: 10, idle_timeout: 20, connect_timeout: 10 });
}

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    ownerId: row.owner_id,
    origin: row.origin,
    assignee: row.assignee,
    state: row.state,
    input: asJsonObject(row.input),
    result: row.result === null ? null : asJsonObject(row.result),
    error: row.error === null ? null : asJsonObject(row.error),
    deadline: row.deadline === null ? null : asDate(row.deadline).toISOString(),
    claimedBy: row.claimed_by,
    leaseUntil: row.lease_until === null ? null : asDate(row.lease_until).toISOString(),
    version: row.version,
    idempotencyKey: row.idempotency_key,
    parentTaskId: row.parent_task_id,
    correlationId: row.correlation_id,
    createdAt: asDate(row.created_at).toISOString(),
    updatedAt: asDate(row.updated_at).toISOString(),
  };
}

function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function asJsonObject(value: JsonObject | string): JsonObject {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as JsonObject;
  throw new Error("Database JSON value is not an object");
}

function asMillis(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "23505";
}
