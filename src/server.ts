import { Kafka, Partitioners } from "kafkajs";
import { loadConfig } from "./config.js";
import { createApp, createNodeServer } from "./app.js";
import { OutboxPublisher } from "./outbox.js";
import { createSql, PostgresTaskRepository } from "./postgres-repository.js";
import { TaskService } from "./service.js";
import { EventDeliveryWorker, EventSubscriptionService } from "./mcp-events.js";
import { PostgresEventRepository } from "./postgres-event-repository.js";
import { TaskEventConsumer } from "./task-event-consumer.js";
import { MuseHookEventService } from "./muse-hook.js";

const config = loadConfig();
const sql = createSql(config.databaseUrl);
const repository = new PostgresTaskRepository(sql, config.kafkaTopic);
const eventRepository = new PostgresEventRepository(sql);
const service = new TaskService(repository);
const eventService = new EventSubscriptionService(eventRepository, config.eventSubscriptionEncryptionKey);
const museHookService = new MuseHookEventService(repository, config.museHookBearerToken, config.workerHmacSecret);
const dependencies = { config, repository, service, eventService, museHookService };
const app = createApp(dependencies);
const server = createNodeServer(app, dependencies);

let kafka: Kafka | undefined;
let producer: ReturnType<Kafka["producer"]> | undefined;
let publisher: OutboxPublisher | undefined;
let eventConsumer: TaskEventConsumer | undefined;
let eventDeliveryWorker: EventDeliveryWorker | undefined;

if (config.kafkaBrokers.length > 0) {
  kafka = new Kafka({ clientId: "agent-hub-outbox", brokers: config.kafkaBrokers });
  producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1, createPartitioner: Partitioners.DefaultPartitioner });
  await producer.connect();
  publisher = new OutboxPublisher(repository, producer);
  void publisher.run().catch((error: unknown) => {
    console.error("outbox publisher stopped unexpectedly", error);
    process.exitCode = 1;
  });
  eventConsumer = new TaskEventConsumer(kafka, config.kafkaTopic, eventService);
  await eventConsumer.start();
  eventDeliveryWorker = new EventDeliveryWorker(eventRepository, eventService);
  void eventDeliveryWorker.run().catch((error: unknown) => {
    console.error("MCP event delivery worker stopped unexpectedly", error);
    process.exitCode = 1;
  });
}

server.listen(config.port, config.host, () => {
  console.log(`agent-hub listening on ${config.host}:${config.port}`);
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  publisher?.stop();
  eventDeliveryWorker?.stop();
  server.close();
  if (eventConsumer) await eventConsumer.stop();
  if (producer) await producer.disconnect();
  await sql.end({ timeout: 5 });
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
