import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type SQLite from "better-sqlite3";
import { loadConfig } from "../config.js";
import { createDatabase } from "./client.js";

const migration = new URL("../../src/db/migrations/0001_init.sql", import.meta.url);

export function migrate(client: SQLite.Database): void {
  client.transaction(() => {
    const version = client.pragma("user_version", { simple: true });
    if (version === 1) return;
    if (version !== 0) throw new Error("无法识别 SQLite 数据库版本");
    client.exec(readFileSync(migration, "utf8"));
    client.pragma("user_version = 1");
  }).immediate();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { client } = createDatabase(loadConfig().SQLITE_DB_PATH);
  try {
    migrate(client);
    console.log("数据库迁移完成");
  } finally {
    client.close();
  }
}
