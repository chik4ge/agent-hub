import { lookup, type LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { promisify } from "node:util";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { request as httpsRequest, Agent } from "node:https";
import ipaddr from "ipaddr.js";

const lookupAll = promisify(lookup);
const MAX_BODY_BYTES = 256 * 1024;

export interface WebhookSubscription {
  id: string;
  url: string;
  secret: string;
}

export interface WebhookPostResult {
  status: number;
  body: Uint8Array;
}

export function validateWebhookSecret(secret: unknown): string {
  if (typeof secret !== "string" || !secret.startsWith("whsec_")) {
    throw new Error("Webhook secret must use the whsec_ prefix");
  }
  const encoded = secret.slice("whsec_".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Webhook secret is not valid base64");
  const key = Buffer.from(encoded, "base64");
  if (key.length < 24 || key.length > 64 || key.toString("base64") !== encoded) {
    throw new Error("Webhook secret must decode to 24 to 64 bytes");
  }
  return secret;
}

export function validateWebhookUrl(value: unknown): URL {
  if (typeof value !== "string") throw new Error("Webhook URL must be a string");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Webhook URL must be an absolute HTTPS URL");
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.hash) {
    throw new Error("Webhook URL must be HTTPS and cannot contain credentials or a fragment");
  }
  if (url.port && url.port !== "443") throw new Error("Webhook URL must use the standard HTTPS port");
  return url;
}

export function createWebhookHeaders(subscription: WebhookSubscription, eventId: string, body: string, timestamp = Math.floor(Date.now() / 1000)): Headers {
  validateWebhookSecret(subscription.secret);
  const key = Buffer.from(subscription.secret.slice("whsec_".length), "base64");
  const time = String(timestamp);
  const signature = createHmac("sha256", key).update(`${eventId}.${time}.${body}`, "utf8").digest("base64");
  return new Headers({
    "content-type": "application/json",
    "webhook-id": eventId,
    "webhook-timestamp": time,
    "webhook-signature": `v1,${signature}`,
    "x-mcp-subscription-id": subscription.id,
  });
}

export async function verifyWebhookCallback(subscription: WebhookSubscription): Promise<void> {
  const url = validateWebhookUrl(subscription.url);
  const challenge = randomUUID();
  const eventId = `msg_verification_${randomUUID()}`;
  const body = JSON.stringify({ type: "verification", challenge });
  const headers = createWebhookHeaders(subscription, eventId, body);
  const result = await postPublicHttps(url, headers, body, 16 * 1024);
  if (result.status < 200 || result.status >= 300) throw new Error("Callback did not return a successful status");
  let received: unknown;
  try {
    received = JSON.parse(Buffer.from(result.body).toString("utf8"));
  } catch {
    throw new Error("Callback did not return JSON");
  }
  if (!isRecord(received) || typeof received.challenge !== "string" || !equalText(received.challenge, challenge)) {
    throw new Error("Callback challenge did not match");
  }
}

export async function deliverWebhook(subscription: WebhookSubscription, event: Record<string, unknown>): Promise<number> {
  const url = validateWebhookUrl(subscription.url);
  const eventId = event.eventId;
  if (typeof eventId !== "string" || !eventId) throw new Error("Event is missing eventId");
  const body = JSON.stringify(event);
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw new Error("Event payload exceeds 256 KiB");
  const headers = createWebhookHeaders(subscription, eventId, body);
  const result = await postPublicHttps(url, headers, body, MAX_BODY_BYTES);
  return result.status;
}

export async function postPublicHttps(url: URL, headers: Headers, body: string, maxResponseBytes: number): Promise<WebhookPostResult> {
  const addresses = await lookupAll(url.hostname, { all: true, verbatim: true }) as LookupAddress[];
  if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) {
    throw new Error("Webhook hostname does not resolve exclusively to public addresses");
  }
  const pinned: LookupAddress[] = addresses.map((entry) => ({ address: entry.address, family: entry.family }));
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    if (typeof options === "object" && options.all) callback(null, pinned);
    else callback(null, pinned[0]!.address, pinned[0]!.family);
  };
  const agent = new Agent({ keepAlive: false, maxSockets: 1, lookup: pinnedLookup });
  try {
    return await new Promise<WebhookPostResult>((resolve, reject) => {
      const request = httpsRequest(url, {
        method: "POST",
        headers: Object.fromEntries(headers.entries()),
        agent,
        timeout: 10_000,
      }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer | Uint8Array | string) => {
          const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += value.byteLength;
          if (size > maxResponseBytes) {
            request.destroy(new Error("Webhook response exceeds its size limit"));
            return;
          }
          chunks.push(value);
        });
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            reject(new Error("Webhook redirects are not allowed"));
            return;
          }
          resolve({ status, body: Buffer.concat(chunks) });
        });
        response.on("error", reject);
      });
      request.on("timeout", () => request.destroy(new Error("Webhook request timed out")));
      request.on("error", reject);
      request.end(body);
    });
  } finally {
    agent.destroy();
  }
}

export function isPublicAddress(value: string): boolean {
  try {
    return ipaddr.process(value).range() === "unicast";
  } catch {
    return false;
  }
}

function equalText(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
