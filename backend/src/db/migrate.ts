import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Sql } from "postgres";
import { loadConfig } from "../config.js";
import { createDatabase } from "./client.js";

const directory = fileURLToPath(new URL("../../src/db/migrations/", import.meta.url));

export async function migrate(client: Sql): Promise<void> {
  const names = (await readdir(directory)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
  const migrations = await Promise.all(names.map(async (name) => {
    const body = await readFile(resolve(directory, name), "utf8");
    return { name, body, hash: createHash("sha256").update(body).digest("hex") };
  }));

  // 串行提交数据库迁移，允许多个进程同时启动。
  await client.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(461075101)`;
    await tx.unsafe(`
      CREATE SCHEMA IF NOT EXISTS flux_migrations;
      CREATE TABLE IF NOT EXISTS flux_migrations.applied (
        name text PRIMARY KEY,
        hash text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      COMMENT ON COLUMN flux_migrations.applied.name IS '已执行的迁移文件名';
      COMMENT ON COLUMN flux_migrations.applied.hash IS '迁移文件内容的 SHA-256 摘要';
      COMMENT ON COLUMN flux_migrations.applied.applied_at IS '迁移成功提交的时间';
    `).simple();
    const applied = await tx<{ name: string; hash: string }[]>`SELECT name, hash FROM flux_migrations.applied`;
    const hashes = new Map(applied.map((row) => [row.name, row.hash]));
    for (const migration of migrations) {
      const hash = hashes.get(migration.name);
      if (hash === migration.hash) continue;
      if (hash) throw new Error(`迁移文件已变更 ${migration.name}`);
      await tx.unsafe(migration.body).simple();
      await tx`INSERT INTO flux_migrations.applied (name, hash) VALUES (${migration.name}, ${migration.hash})`;
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { client } = createDatabase(loadConfig().DATABASE_URL);
  try {
    await migrate(client);
    console.log("数据库迁移完成");
  } finally {
    await client.end();
  }
}
