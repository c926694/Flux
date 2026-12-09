import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type SQLite from "better-sqlite3";
import { loadConfig } from "../config.js";
import { createDatabase } from "./client.js";

const migrations = ["0001_init.sql", "0002_session_modes.sql", "0003_model_registry.sql"];

export function migrate(client: SQLite.Database): void {
  client.transaction(() => {
    const version = client.pragma("user_version", { simple: true });
    if (typeof version !== "number" || version < 0 || version > migrations.length) {
      throw new Error("无法识别 SQLite 数据库版本");
    }
    // 空库使用当前完整表结构，既有数据库按版本增量升级。
    for (const name of version === 0 ? migrations.slice(0, 1) : migrations.slice(version)) {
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
