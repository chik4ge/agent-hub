import { Kafka, Partitioners } from "kafkajs";
import { loadConfig } from "./config.js";
import { createApp, createNodeServer } from "./app.js";
import { OutboxPublisher } from "./outbox.js";
import { createSql, PostgresTaskRepository } from "./postgres-repository.js";
import { TaskService } from "./service.js";

const config = loadConfig();
const sql = createSql(config.databaseUrl);
const repository = new PostgresTaskRepository(sql, config.kafkaTopic);
const service = new TaskService(repository);
const app = createApp({ config, repository, service });
const server = createNodeServer(app, { config, repository, service });

let kafka: Kafka | undefined;
let producer: ReturnType<Kafka["producer"]> | undefined;
let publisher: OutboxPublisher | undefined;

if (config.kafkaBrokers.length > 0) {
  kafka = new Kafka({ clientId: "agent-hub-outbox", brokers: config.kafkaBrokers });
  producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1, createPartitioner: Partitioners.DefaultPartitioner });
  await producer.connect();
  publisher = new OutboxPublisher(repository, producer);
  void publisher.run().catch((error: unknown) => {
    console.error("outbox publisher stopped unexpectedly", error);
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
  server.close();
  if (producer) await producer.disconnect();
  await sql.end({ timeout: 5 });
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
