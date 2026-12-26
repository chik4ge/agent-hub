import { randomUUID } from "node:crypto";
import type { Producer } from "kafkajs";
import type { TaskRepository } from "./repository.js";

export class OutboxPublisher {
  private stopped = false;
  private readonly workerId = randomUUID();

  constructor(private readonly repository: TaskRepository, private readonly producer: Producer) {}

  stop(): void {
    this.stopped = true;
  }

  async run(): Promise<void> {
    while (!this.stopped) {
      const entries = await this.repository.claimOutbox(this.workerId, 50);
      if (entries.length === 0) {
        await wait(1000);
        continue;
      }
      for (const entry of entries) {
        if (this.stopped) break;
        try {
          await this.producer.send({
            topic: entry.topic,
            acks: -1,
            messages: [{ key: entry.taskId, value: JSON.stringify(entry.payload), headers: { "event-id": entry.id } }],
          });
          await this.repository.markOutboxPublished(entry.id, this.workerId);
        } catch (error) {
          const delay = Math.min(60_000, 250 * 2 ** Math.min(entry.attempts - 1, 8));
          await this.repository.retryOutbox(entry.id, this.workerId, delay);
          console.error("outbox delivery failed", { eventId: entry.id, error });
        }
      }
    }
  }
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
