import type { Kafka, Consumer } from "kafkajs";
import { EventSubscriptionService } from "./mcp-events.js";
import type { TaskLifecycleEvent } from "./event-repository.js";

export class TaskEventConsumer {
  private readonly consumer: Consumer;
  private started = false;

  constructor(kafka: Kafka, private readonly topic: string, private readonly eventService: EventSubscriptionService) {
    this.consumer = kafka.consumer({ groupId: "agent-hub-mcp-events", allowAutoTopicCreation: false });
  }

  async start(): Promise<void> {
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: this.topic, fromBeginning: false });
    this.started = true;
    await this.consumer.run({
      autoCommit: false,
      eachMessage: async ({ topic, partition, message }) => {
        if (!message.value) {
          await this.commit(topic, partition, message.offset);
          return;
        }
        let event: unknown;
        try {
          event = JSON.parse(message.value.toString("utf8"));
        } catch {
          console.error("Skipping invalid task event from Kafka", { topic, partition, offset: message.offset });
          await this.commit(topic, partition, message.offset);
          return;
        }
        try {
          await this.eventService.enqueue(event as TaskLifecycleEvent);
        } catch (error) {
          console.error("Task event could not be queued for MCP delivery", {
            topic,
            partition,
            offset: message.offset,
            error: error instanceof Error ? error.name : "UnknownError",
          });
          throw error;
        }
        await this.commit(topic, partition, message.offset);
      },
    });
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    await this.consumer.stop();
    await this.consumer.disconnect();
  }

  private async commit(topic: string, partition: number, offset: string): Promise<void> {
    await this.consumer.commitOffsets([{ topic, partition, offset: (BigInt(offset) + 1n).toString() }]);
  }
}
