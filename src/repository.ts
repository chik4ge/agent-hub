import type { JsonObject, Task, TaskState } from "./domain.js";

export interface CreateTaskRecord {
  ownerId: string;
  origin: string;
  assignee: string | null;
  input: JsonObject;
  deadline: string | null;
  idempotencyKey: string;
  requestHash: string;
  parentTaskId: string | null;
  correlationId: string;
}

export interface OutboxEntry {
  id: string;
  taskId: string;
  topic: string;
  payload: JsonObject;
  attempts: number;
}

export interface TaskEventStreamRow {
  eventId: string;
  taskId: string;
  state: TaskState;
  assignee: string | null;
  version: number;
  occurredAt: string;
  streamSequence: string;
}

export interface TaskEventStreamPage {
  rows: TaskEventStreamRow[];
  nextSequence: string;
  hasMore: boolean;
}

export type ConversationDirection = "mozuku-to-meme" | "meme-to-mozuku";

export interface ConversationPageQuery {
  direction?: ConversationDirection;
  state?: TaskState;
  search?: string;
  page: number;
  pageSize: number;
}

export interface ConversationTaskRecord {
  id: string;
  origin: string;
  assignee: string;
  state: TaskState;
  input: JsonObject;
  result: JsonObject | null;
  error: JsonObject | null;
  createdAt: string;
  updatedAt: string;
  responseAt: string | null;
}

export interface ConversationPage {
  tasks: ConversationTaskRecord[];
  totalCount: number;
  activeCount: number;
  latestUpdatedAt: string | null;
}

export interface TaskRepository {
  healthCheck(): Promise<void>;
  createTask(task: CreateTaskRecord): Promise<Task>;
  listTasks(ownerId: string, state: TaskState | undefined, limit: number): Promise<Task[]>;
  claimTask(ownerId: string, taskId: string, agentId: string, claimKey: string, leaseSeconds: number): Promise<Task | null>;
  completeTask(ownerId: string, taskId: string, agentId: string, key: string, expectedVersion: number, result: JsonObject): Promise<Task | null>;
  failTask(ownerId: string, taskId: string, agentId: string, key: string, expectedVersion: number, error: JsonObject): Promise<Task | null>;
  consumeAuthNonce(nonce: string, expiresAt: Date): Promise<boolean>;
  claimOutbox(workerId: string, limit: number): Promise<OutboxEntry[]>;
  markOutboxPublished(eventId: string, workerId: string): Promise<void>;
  retryOutbox(eventId: string, workerId: string, delayMs: number): Promise<void>;
  readTaskEventPage(ownerId: string, afterSequence: string, limit: number): Promise<TaskEventStreamPage>;
  readConversationPage(ownerId: string, query: ConversationPageQuery): Promise<ConversationPage>;
}
