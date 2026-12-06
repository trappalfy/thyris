import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { PACKAGE_ROOT } from "../config";
import type { Logger } from "../log";

export type Db = pg.Pool;

export function createDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
  // NUMERIC and BIGINT come back as strings; callers convert to bigint explicitly.
  pool.on("error", () => {
    /* idle client errors surface through the health check */
  });
  return pool;
}

export const MIGRATIONS_DIR = path.join(PACKAGE_ROOT, "src", "db", "migrations");

/** Apply pending SQL migrations in file order, each in its own transaction, under an advisory lock. */
export async function migrate(db: Db, log?: Logger): Promise<string[]> {
  const client = await db.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('thyris_indexer_migrations'))");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    const done = new Set((await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, f), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
        await client.query("COMMIT");
        applied.push(f);
        log?.info({ migration: f }, "migration applied");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('thyris_indexer_migrations'))").catch(() => {});
    client.release();
  }
  return applied;
}
