import fs from "fs";
import path from "path";
import { createDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import { exportLogicalBackup, runBackupRestoreDrill } from "@/lib/db/backup";

/**
 * Executable Backup & Restore Verification Drill (Section 18).
 * Usage:
 *   npm run drill:backup
 *   DATABASE_URL=postgresql://... npm run drill:backup
 */
async function main() {
  const sourceUrl = process.env.DRILL_SOURCE_DATABASE_URL || "pglite://memory";
  const ephemeralSeed = sourceUrl === "pglite://memory";

  console.log("=== Trinity University Attendance PWA — Backup & Restore Drill ===");
  console.log(`Source DB: ${ephemeralSeed ? "ephemeral seeded PGlite (memory)" : sourceUrl}`);

  const sourceDb = createDb(sourceUrl);
  const targetDb = createDb("pglite://memory");

  try {
    if (ephemeralSeed) {
      await runMigrations(sourceDb);
      const seedDir = path.resolve(process.cwd(), "seeds/trinity-pilot-dataset");
      const adapter = CsvPortalAdapter.fromDirectory(seedDir);
      await importFromPortalAdapter(sourceDb, adapter, {
        actorId: null,
        ip: "127.0.0.1",
      });
    }

    // Also emit an inspection snapshot into .data/last-backup-drill.json if .data exists
    const snapshot = await exportLogicalBackup(sourceDb);
    const outDir = path.resolve(process.cwd(), ".data");
    if (fs.existsSync(outDir)) {
      fs.writeFileSync(
        path.join(outDir, "last-backup-drill.meta.json"),
        JSON.stringify(
          {
            createdAt: snapshot.createdAt,
            sha256: snapshot.sha256,
            rowCounts: snapshot.rowCounts,
          },
          null,
          2,
        ),
      );
    }

    const result = await runBackupRestoreDrill(sourceDb, targetDb);

    console.log(`Checksum verified: ${result.checksumVerified ? "YES" : "NO"} (sha256=${snapshot.sha256.slice(0, 16)}...)`);
    console.log(`Tables verified:   ${result.totalTablesVerified}`);
    console.log(`Rows restored:     ${result.totalRowsRestored}`);
    console.log(`Audit log rows:    ${result.auditRowCount}`);
    console.log(
      `Audit immutability trigger active after restore: ${result.auditLogImmutableAfterRestore ? "YES" : "NO"}`,
    );
    console.log(`Drill duration:    ${result.durationMs} ms`);

    if (
      !result.checksumVerified ||
      result.mismatches.length > 0 ||
      !result.auditLogImmutableAfterRestore
    ) {
      console.error("BACKUP/RESTORE DRILL FAILED:", JSON.stringify(result, null, 2));
      process.exitCode = 1;
      return;
    }

    console.log("RESULT: PASS — 100% row-count parity and audit_log immutability verified.");
  } finally {
    await sourceDb.close();
    await targetDb.close();
  }
}

main().catch((err) => {
  console.error("Backup/restore drill crashed:", err);
  process.exit(1);
});
