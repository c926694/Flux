import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type SQLite from "better-sqlite3";
import { loadConfig } from "../config.js";
import { createDatabase } from "./client.js";

const migrations = ["0001_init.sql", "0002_session_modes.sql"];

export function migrate(client: SQLite.Database): void {
  client.transaction(() => {
    const version = client.pragma("user_version", { simple: true });
    if (typeof version !== "number" || version < 0 || version > migrations.length) {
      throw new Error("无法识别 SQLite 数据库版本");
    }
    for (const name of migrations.slice(version)) {
      client.exec(readFileSync(new URL("../../src/db/migrations/" + name, import.meta.url), "utf8"));
    }
    if (version < migrations.length) client.pragma(`user_version = ${migrations.length}`);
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
