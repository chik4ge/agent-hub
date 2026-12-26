import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import type { EventDeliveryRecord, EventRepository, EventSubscriptionRecord, TaskLifecycleEvent } from "./event-repository.js";
import type { JsonObject } from "./domain.js";
import { taskEventEnvelope } from "./mcp-events.js";

type SubscriptionRow = {
  id: string;
  filters: JsonObject | string;
};

export class PostgresEventRepository implements EventRepository {
  constructor(private readonly sql: Sql) {}

  async taskBelongsToOwner(ownerId: string, taskId: string): Promise<boolean> {
    const [task] = await this.sql<{ id: string }[]>`SELECT id FROM tasks WHERE id = ${taskId} AND owner_id = ${ownerId}`;
    return Boolean(task);
  }

  async upsertSubscription(subscription: EventSubscriptionRecord): Promise<void> {
    await this.sql`
      INSERT INTO mcp_event_subscriptions (id, owner_id, agent_id, event_name, filters, callback_url, secret_ciphertext, expires_at)
      VALUES (${subscription.id}, ${subscription.ownerId}, ${subscription.agentId}, ${subscription.eventName},
        ${JSON.stringify(subscription.filters)}::jsonb, ${subscription.callbackUrl}, ${subscription.secretCiphertext}, ${subscription.expiresAt})
      ON CONFLICT (id) DO UPDATE SET
        filters = EXCLUDED.filters,
        callback_url = EXCLUDED.callback_url,
        secret_ciphertext = EXCLUDED.secret_ciphertext,
        expires_at = EXCLUDED.expires_at,
        revoked_at = NULL,
        updated_at = now()
      WHERE mcp_event_subscriptions.owner_id = EXCLUDED.owner_id
        AND mcp_event_subscriptions.agent_id = EXCLUDED.agent_id
    `;
  }

  async unsubscribe(ownerId: string, agentId: string, subscriptionId: string): Promise<boolean> {
    return this.sql.begin(async (tx) => {
      const [revoked] = await tx<{ id: string }[]>`
        UPDATE mcp_event_subscriptions SET revoked_at = now(), secret_ciphertext = '', updated_at = now()
        WHERE id = ${subscriptionId} AND owner_id = ${ownerId} AND agent_id = ${agentId} AND revoked_at IS NULL
        RETURNING id
      `;
      if (!revoked) return false;
      await tx`
        UPDATE event_delivery_jobs SET cancelled_at = now(), lease_owner = NULL, lease_until = NULL
        WHERE subscription_id = ${subscriptionId} AND delivered_at IS NULL AND cancelled_at IS NULL
      `;
      return true;
    });
  }

  async enqueueDeliveries(event: TaskLifecycleEvent): Promise<number> {
    const envelope = taskEventEnvelope(event);
    return this.sql.begin(async (tx) => {
      const subscriptions = await tx<SubscriptionRow[]>`
        SELECT id, filters FROM mcp_event_subscriptions
        WHERE owner_id = ${event.ownerId} AND event_name = ${envelope.name}
          AND revoked_at IS NULL AND expires_at > now()
        ORDER BY id
      `;
      let inserted = 0;
      for (const subscription of subscriptions) {
        const filters = asJsonObject(subscription.filters);
        if (!matchesFilters(filters, event)) continue;
        const result = await tx`
          INSERT INTO event_delivery_jobs (id, subscription_id, event_id, event_name, payload)
          VALUES (${randomUUID()}, ${subscription.id}, ${event.id}, ${envelope.name}, ${JSON.stringify(envelope)}::jsonb)
          ON CONFLICT (event_id, subscription_id) DO NOTHING
          RETURNING id
        `;
        inserted += result.length;
      }
      return inserted;
    });
  }

  async claimDeliveries(workerId: string, limit: number): Promise<EventDeliveryRecord[]> {
    const rows = await this.sql.begin(async (tx) => {
      await tx`
        UPDATE event_delivery_jobs AS job SET cancelled_at = now(), lease_owner = NULL, lease_until = NULL
        WHERE job.delivered_at IS NULL AND job.cancelled_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM mcp_event_subscriptions AS subscription
            WHERE subscription.id = job.subscription_id
              AND subscription.revoked_at IS NULL AND subscription.expires_at > now()
          )
      `;
      return tx<{
        id: string;
        subscription_id: string;
        event_id: string;
        callback_url: string;
        secret_ciphertext: string;
        payload: JsonObject | string;
        attempts: number;
      }[]>`
        WITH picked AS (
          SELECT job.id
          FROM event_delivery_jobs AS job
          JOIN mcp_event_subscriptions AS subscription ON subscription.id = job.subscription_id
          WHERE job.delivered_at IS NULL AND job.cancelled_at IS NULL AND job.available_at <= now()
            AND (job.lease_until IS NULL OR job.lease_until < now())
            AND subscription.revoked_at IS NULL AND subscription.expires_at > now()
          ORDER BY job.created_at, job.id
          FOR UPDATE OF job SKIP LOCKED
          LIMIT ${limit}
        )
        UPDATE event_delivery_jobs AS job
        SET lease_owner = ${workerId}, lease_until = now() + interval '30 seconds', attempts = job.attempts + 1
        FROM picked, mcp_event_subscriptions AS subscription
        WHERE job.id = picked.id AND subscription.id = job.subscription_id
        RETURNING job.id, job.subscription_id, job.event_id, subscription.callback_url,
          subscription.secret_ciphertext, job.payload, job.attempts
      `;
    });
    return rows.map((row) => ({
      id: row.id,
      subscriptionId: row.subscription_id,
      eventId: row.event_id,
      callbackUrl: row.callback_url,
      secretCiphertext: row.secret_ciphertext,
      event: asJsonObject(row.payload),
      attempts: row.attempts,
    }));
  }

  async markDeliveryComplete(deliveryId: string, workerId: string): Promise<void> {
    await this.sql`
      UPDATE event_delivery_jobs SET delivered_at = now(), lease_owner = NULL, lease_until = NULL
      WHERE id = ${deliveryId} AND lease_owner = ${workerId} AND delivered_at IS NULL AND cancelled_at IS NULL
    `;
  }

  async retryDelivery(deliveryId: string, workerId: string, delayMs: number): Promise<void> {
    await this.sql`
      UPDATE event_delivery_jobs SET available_at = now() + (${delayMs} * interval '1 millisecond'),
        lease_owner = NULL, lease_until = NULL
      WHERE id = ${deliveryId} AND lease_owner = ${workerId} AND delivered_at IS NULL AND cancelled_at IS NULL
    `;
  }

  async deactivateSubscription(subscriptionId: string): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`UPDATE mcp_event_subscriptions SET revoked_at = now(), secret_ciphertext = '', updated_at = now() WHERE id = ${subscriptionId} AND revoked_at IS NULL`;
      await tx`
        UPDATE event_delivery_jobs SET cancelled_at = now(), lease_owner = NULL, lease_until = NULL
        WHERE subscription_id = ${subscriptionId} AND delivered_at IS NULL AND cancelled_at IS NULL
      `;
    });
  }
}

function matchesFilters(filters: JsonObject, event: TaskLifecycleEvent): boolean {
  if (filters.taskId !== undefined && filters.taskId !== event.taskId) return false;
  if (filters.states !== undefined && (!Array.isArray(filters.states) || !filters.states.includes(event.state))) return false;
  return true;
}

function asJsonObject(value: JsonObject | string): JsonObject {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Database JSON value is not an object");
  return parsed as JsonObject;
}
