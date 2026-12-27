/**
 * DATABASE CONNECTION
 * Two choices behind the same functions: a real Postgres online (Neon), or a small Postgres
 * inside the app for laptops and tests. The rest of the code does not know which one is used.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { config } from "../config.js";

type Row = Record<string, any>;
// Everything the app may do with the database.
export interface Db {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs fn in one transaction. Throwing rolls everything back. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Used inside a transaction, so every step belongs to that same transaction.
const nested = (query: Db["query"]): Db => ({
  query,
  tx: (fn) => fn(nested(query)), // already inside a transaction
  close: async () => {},
});

// Choice 1: a real Postgres server, used online.
function openPostgres(url: string): Db {
  const local = /localhost|127\.0\.0\.1|host=\//.test(url);
  const pool = new pg.Pool({ connectionString: url, max: 10, ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: true } });
  pool.on("error", (err) => console.error("[db] idle client error", err.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows as any,
    // BEGIN, do the work, COMMIT. If anything fails, ROLLBACK undoes all of it.
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(nested(async (sql, params) => (await client.query(sql, params as any[])).rows as any));
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

// Choice 2: Postgres inside the app. Nothing to install.
async function openEmbedded(dir: string): Promise<Db> {
  const lite = dir === "memory" ? new PGlite() : new PGlite(dir);
  await lite.waitReady;
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any,
    tx: (fn) => lite.transaction((t) => fn(nested(async (sql, params) => (await t.query(sql, params as any[])).rows as any))) as Promise<any>,
    close: () => lite.close(),
  };
}

// Picks one of the two and creates the tables from schema.sql if they are missing.
export async function openDb(): Promise<Db> {
  const db = config.databaseUrl ? openPostgres(config.databaseUrl) : await openEmbedded(config.pgliteDir);
  const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");
  for (const statement of schema.split(";").map((s) => s.trim()).filter(Boolean)) await db.query(statement);
  return db;
}
