import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "./domain.js";
import type { TaskEventStreamRow, TaskRepository } from "./repository.js";

const HOOK_OWNER_ID = "home";
const HOOK_ASSIGNEE_ID = "meme";
const CURSOR_VERSION = 1;
const MAX_PAGE_SIZE = 200;
const MAX_INT64 = 9_223_372_036_854_775_807n;

export const MUSE_HOOK_STREAM_DEFAULTS = {
  maxDurationMs: 240_000,
  pollIntervalMs: 5_000,
  heartbeatMs: 15_000,
} as const;

export interface MuseHookEvent {
  eventId: string;
  taskId: string;
  state: "queued";
  assignee: "meme";
  version: number;
  occurredAt: string;
}

export interface MuseHookEventPage {
  events: MuseHookEvent[];
  cursor: string;
  hasMore: boolean;
}

interface CursorClaims {
  v: 1;
  ownerId: "home";
  assignee: "meme";
  after: string;
}

export class MuseHookEventService {
  private readonly cursorKey: Buffer;

  constructor(
    private readonly repository: Pick<TaskRepository, "readTaskEventPage">,
    private readonly bearerToken: string,
    cursorSigningSecret: string,
  ) {
    this.cursorKey = createHmac("sha256", cursorSigningSecret).update("agent-hub:muse-hook:cursor:v1\nhome\nmeme", "utf8").digest();
  }

  authenticate(request: Request): void {
    if (!this.bearerToken) throw new AppError(503, "hook_not_configured", "Muse Hook authentication is not configured");
    const header = request.headers.get("authorization") ?? "";
    const match = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(header);
    const token = match?.[1] ?? "";
    const expected = createHash("sha256").update(this.bearerToken, "utf8").digest();
    const actual = createHash("sha256").update(token, "utf8").digest();
    if (!match || !timingSafeEqual(actual, expected)) {
      throw new AppError(401, "invalid_hook_token", "Muse Hook bearer token is invalid");
    }
  }

  async poll(cursor?: string): Promise<MuseHookEventPage> {
    const after = cursor === undefined || cursor === "" ? "0" : this.decodeCursor(cursor);
    const page = await this.repository.readTaskEventPage(HOOK_OWNER_ID, after, MAX_PAGE_SIZE);
    const events = page.rows
      .filter((row) => row.state === "queued" && row.assignee === HOOK_ASSIGNEE_ID)
      .map(toHookEvent);
    return { events, cursor: this.encodeCursor(page.nextSequence), hasMore: page.hasMore };
  }

  private encodeCursor(after: string): string {
    const claims: CursorClaims = { v: CURSOR_VERSION, ownerId: HOOK_OWNER_ID, assignee: HOOK_ASSIGNEE_ID, after };
    const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
    const signature = createHmac("sha256", this.cursorKey).update(payload, "utf8").digest("base64url");
    return `mh1.${payload}.${signature}`;
  }

  private decodeCursor(cursor: string): string {
    if (cursor.length > 512) throw invalidCursor();
    const parts = cursor.split(".");
    if (parts.length !== 3 || parts[0] !== "mh1" || !parts[1] || !parts[2]) throw invalidCursor();
    const [version, payload, signature] = parts;
    if (version !== "mh1" || !payload || !signature) throw invalidCursor();
    const expected = createHmac("sha256", this.cursorKey).update(payload, "utf8").digest();
    let actual: Buffer;
    try {
      actual = Buffer.from(signature, "base64url");
    } catch {
      throw invalidCursor();
    }
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalidCursor();
    let claims: unknown;
    try {
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      throw invalidCursor();
    }
    if (!isCursorClaims(claims)) throw invalidCursor();
    return claims.after;
  }
}

function toHookEvent(row: TaskEventStreamRow): MuseHookEvent {
  return {
    eventId: row.eventId,
    taskId: row.taskId,
    state: "queued",
    assignee: "meme",
    version: row.version,
    occurredAt: row.occurredAt,
  };
}

function isCursorClaims(value: unknown): value is CursorClaims {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.v !== CURSOR_VERSION || candidate.ownerId !== HOOK_OWNER_ID || candidate.assignee !== HOOK_ASSIGNEE_ID) return false;
  if (typeof candidate.after !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(candidate.after)) return false;
  try {
    return BigInt(candidate.after) <= MAX_INT64;
  } catch {
    return false;
  }
}

function invalidCursor(): AppError {
  return new AppError(400, "invalid_cursor", "Cursor is invalid or belongs to a different Hook credential; restart with no cursor");
}

