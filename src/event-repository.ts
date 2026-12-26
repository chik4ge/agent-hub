import type { JsonObject, TaskState } from "./domain.js";

export interface TaskLifecycleEvent extends JsonObject {
  id: string;
  type: string;
  taskId: string;
  ownerId: string;
  origin: string;
  assignee: string | null;
  actor: string;
  state: TaskState;
  version: number;
  parentTaskId: string | null;
  correlationId: string;
  occurredAt: string;
}

export interface EventSubscriptionRecord {
  id: string;
  ownerId: string;
  agentId: string;
  eventName: string;
  filters: JsonObject;
  callbackUrl: string;
  secretCiphertext: string;
  expiresAt: Date;
}

export interface EventDeliveryRecord {
  id: string;
  subscriptionId: string;
  eventId: string;
  callbackUrl: string;
  secretCiphertext: string;
  event: JsonObject;
  attempts: number;
}

export interface EventRepository {
  taskBelongsToOwner(ownerId: string, taskId: string): Promise<boolean>;
  upsertSubscription(subscription: EventSubscriptionRecord): Promise<void>;
  unsubscribe(ownerId: string, agentId: string, subscriptionId: string): Promise<boolean>;
  enqueueDeliveries(event: TaskLifecycleEvent): Promise<number>;
  claimDeliveries(workerId: string, limit: number): Promise<EventDeliveryRecord[]>;
  markDeliveryComplete(deliveryId: string, workerId: string): Promise<void>;
  retryDelivery(deliveryId: string, workerId: string, delayMs: number): Promise<void>;
  deactivateSubscription(subscriptionId: string): Promise<void>;
}
