import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL ?? databaseUrlFromEnvironment(process.env);
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const sql = postgres(databaseUrl, { max: 1 });
try {
  const directory = new URL("../migrations/", import.meta.url);
  const names = (await readdir(directory)).filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
  const applied = await sql.begin(async (tx) => {
    await tx`CREATE TABLE IF NOT EXISTS agent_hub_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`;
    const justApplied = [];
    for (const name of names) {
      const [existing] = await tx`SELECT name FROM agent_hub_migrations WHERE name = ${name}`;
      if (existing) continue;
      const migration = await readFile(new URL(name, directory), "utf8");
      await tx.unsafe(migration);
      await tx`INSERT INTO agent_hub_migrations (name) VALUES (${name})`;
      justApplied.push(name);
    }
    return justApplied;
  });
  if (applied.length === 0) process.stdout.write("Database schema is up to date\n");
  for (const name of applied) process.stdout.write(`Applied migrations/${name}\n`);
} finally {
  await sql.end();
}

function databaseUrlFromEnvironment(env) {
  const host = env.DATABASE_HOST ?? "localhost";
  const database = env.DATABASE_NAME ?? "agent_hub";
  const user = env.DATABASE_USER ?? (env.NODE_ENV === "production" ? "" : "agent_hub");
  const password = env.DATABASE_PASSWORD ?? (env.NODE_ENV === "production" ? "" : "agent_hub_dev");
  if (!user || !password) throw new Error("DATABASE_PASSWORD and DATABASE_USER are required when DATABASE_URL is not set");
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:5432/${encodeURIComponent(database)}`;
}
