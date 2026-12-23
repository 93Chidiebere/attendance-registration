import fs from "fs";
import path from "path";
import { Pool, type QueryResultRow } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { getEnv } from "@/lib/env";

export interface DbQueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number;
}

export interface DatabaseClient {
  readonly driver: "pg" | "pglite";
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<DbQueryResult<T>>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DatabaseClient) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

function shouldUseCloudSsl(connectionString: string): boolean {
  const lower = connectionString.toLowerCase();
  if (lower.includes("sslmode=disable")) return false;
  return (
    lower.includes("sslmode=require") ||
    lower.includes("neon.tech") ||
    lower.includes("supabase.co") ||
    lower.includes("supabase.com") ||
    lower.includes("render.com") ||
    lower.includes("aivencloud.com") ||
    lower.includes("rlwy.net")
  );
}

class PgDatabaseClient implements DatabaseClient {
  public readonly driver = "pg" as const;
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: process.env.NODE_ENV === "production" ? 5 : 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 8_000,
      ...(shouldUseCloudSsl(connectionString)
        ? { ssl: { rejectUnauthorized: false } }
        : {}),
    });
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<DbQueryResult<T>> {
    const result = await this.pool.query<T>(sql, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async transaction<T>(fn: (tx: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const txClient: DatabaseClient = {
        driver: "pg",
        query: async <R extends QueryResultRow = QueryResultRow>(
          sql: string,
          params: unknown[] = [],
        ) => {
          const res = await client.query<R>(sql, params);
          return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
        },
        exec: async (sql: string) => {
          await client.query(sql);
        },
        transaction: async <R>(nested: (inner: DatabaseClient) => Promise<R>) => nested(txClient),
        ping: async () => {
          await client.query("SELECT 1");
          return true;
        },
        close: async () => undefined,
      };
      const value = await fn(txClient);
      await client.query("COMMIT");
      return value;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    await this.pool.query("SELECT 1");
    return true;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PGliteDatabaseClient implements DatabaseClient {
  public readonly driver = "pglite" as const;
  private readonly pg: PGlite;
  private readonly ready: Promise<void>;

  constructor(dataDir?: string) {
    if (dataDir && dataDir !== "memory") {
      const resolved = path.resolve(process.cwd(), dataDir);
      fs.mkdirSync(resolved, { recursive: true });
      this.pg = new PGlite(resolved);
    } else {
      this.pg = new PGlite();
    }
    this.ready = this.pg.waitReady;
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<DbQueryResult<T>> {
    await this.ready;
    const res = await this.pg.query<T>(sql, params);
    return {
      rows: res.rows,
      rowCount: res.affectedRows ?? res.rows.length,
    };
  }

  async exec(sql: string): Promise<void> {
    await this.ready;
    await this.pg.exec(sql);
  }

  async transaction<T>(fn: (tx: DatabaseClient) => Promise<T>): Promise<T> {
    await this.ready;
    return this.pg.transaction(async (innerTx) => {
      const txClient: DatabaseClient = {
        driver: "pglite",
        query: async <R extends QueryResultRow = QueryResultRow>(
          sql: string,
          params: unknown[] = [],
        ) => {
          const res = await innerTx.query<R>(sql, params);
          return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
        },
        exec: async (sql: string) => {
          await innerTx.exec(sql);
        },
        transaction: async <R>(nested: (inner: DatabaseClient) => Promise<R>) => nested(txClient),
        ping: async () => {
          await innerTx.query("SELECT 1");
          return true;
        },
        close: async () => undefined,
      };
      return fn(txClient);
    });
  }

  async ping(): Promise<boolean> {
    await this.ready;
    await this.pg.query("SELECT 1");
    return true;
  }

  async close(): Promise<void> {
    await this.ready;
    await this.pg.close();
  }
}

export function createDb(databaseUrl: string): DatabaseClient {
  if (databaseUrl.startsWith("pglite://")) {
    const target = databaseUrl.slice("pglite://".length).trim();
    return new PGliteDatabaseClient(target || "memory");
  }
  return new PgDatabaseClient(databaseUrl);
}

const globalForDb = globalThis as unknown as {
  __attendanceDb?: DatabaseClient;
  __attendanceDbUrl?: string;
};

export function getDb(): DatabaseClient {
  const { DATABASE_URL } = getEnv();
  if (!globalForDb.__attendanceDb || globalForDb.__attendanceDbUrl !== DATABASE_URL) {
    globalForDb.__attendanceDb = createDb(DATABASE_URL);
    globalForDb.__attendanceDbUrl = DATABASE_URL;
  }
  return globalForDb.__attendanceDb;
}

export async function resetDbSingleton(): Promise<void> {
  if (globalForDb.__attendanceDb) {
    await globalForDb.__attendanceDb.close();
    globalForDb.__attendanceDb = undefined;
    globalForDb.__attendanceDbUrl = undefined;
  }
}
