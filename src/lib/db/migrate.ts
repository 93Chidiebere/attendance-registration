import fs from "fs";
import path from "path";
import type { DatabaseClient } from "@/lib/db/client";
import { logger } from "@/lib/logger";

export interface MigrationSummary {
  applied: string[];
  skipped: string[];
}

export async function runMigrations(
  db: DatabaseClient,
  migrationsDir: string = path.resolve(process.cwd(), "migrations"),
): Promise<MigrationSummary> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await db.query<{ filename: string }>(
    "SELECT filename FROM schema_migrations ORDER BY filename ASC",
  );
  const alreadyApplied = new Set(appliedRes.rows.map((r) => r.filename));

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const filename of files) {
    if (alreadyApplied.has(filename)) {
      skipped.push(filename);
      continue;
    }

    const sql = fs.readFileSync(path.join(migrationsDir, filename), "utf8");
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
    });

    applied.push(filename);
    logger.info({ migration: filename, driver: db.driver }, "Applied database migration");
  }

  return { applied, skipped };
}
