import crypto from "crypto";
import type { DatabaseClient } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";

/**
 * FK-safe topological order of all application tables across migrations 0001..0008.
 * Used for deterministic logical backup/restore verification drills (Section 18).
 */
export const BACKUP_TABLES_IN_ORDER = [
  "faculties",
  "departments",
  "users",
  "config_settings",
  "audit_log",
  "roles_assignments",
  "academic_sessions",
  "semesters",
  "courses",
  "course_offerings",
  "offering_lecturers",
  "registrations",
  "venues",
  "timetable_slots",
  "class_sessions",
  "reschedule_requests",
  "cancellations",
  "notifications",
  "devices",
  "attempt_tickets",
  "attendance_records",
  "attendance_checks",
  "consents",
  "face_templates",
  "liveness_challenges",
  "flagged_face_captures",
  "manual_overrides",
  "disputes",
  "lecturer_absent_reports",
  "student_exam_passes",
  "exam_sessions",
  "exam_invigilators",
  "exam_attendance_records",
] as const;

export type BackupTableName = (typeof BACKUP_TABLES_IN_ORDER)[number];

export interface LogicalBackupSnapshot {
  formatVersion: 1;
  createdAt: string;
  sourceDriver: "pg" | "pglite";
  rowCounts: Record<string, number>;
  tables: Record<string, Record<string, unknown>[]>;
  sha256: string;
}

export interface BackupRestoreDrillResult {
  checksumVerified: boolean;
  totalTablesVerified: number;
  totalRowsRestored: number;
  mismatches: Array<{ table: string; expected: number; actual: number }>;
  auditLogImmutableAfterRestore: boolean;
  auditRowCount: number;
  durationMs: number;
}

function computeTablesChecksum(tables: Record<string, Record<string, unknown>[]>): string {
  return crypto.createHash("sha256").update(JSON.stringify(tables)).digest("hex");
}

function serializeValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (Buffer.isBuffer(val)) return `\\x${val.toString("hex")}`;
  if (val instanceof Uint8Array) return `\\x${Buffer.from(val).toString("hex")}`;
  return val;
}

/**
 * Export all migrated tables from sourceDb into a checksummed logical backup snapshot.
 */
export async function exportLogicalBackup(db: DatabaseClient): Promise<LogicalBackupSnapshot> {
  const existingTablesRes = await db.query<{ table_name: string }>(
    `SELECT table_name
       FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const existingSet = new Set(existingTablesRes.rows.map((r) => r.table_name));

  const tables: Record<string, Record<string, unknown>[]> = {};
  const rowCounts: Record<string, number> = {};

  for (const table of BACKUP_TABLES_IN_ORDER) {
    if (!existingSet.has(table)) continue;
    const orderClause =
      table === "class_sessions"
        ? " ORDER BY rescheduled_from_session_id NULLS FIRST, created_at ASC"
        : "";
    const res = await db.query<Record<string, unknown>>(`SELECT * FROM "${table}"${orderClause}`);
    const rows = res.rows.map((row) => {
      const normalized: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        normalized[k] = serializeValue(v);
      }
      return normalized;
    });
    tables[table] = rows;
    rowCounts[table] = rows.length;
  }

  return {
    formatVersion: 1,
    createdAt: new Date().toISOString(),
    sourceDriver: db.driver,
    rowCounts,
    tables,
    sha256: computeTablesChecksum(tables),
  };
}

/**
 * Verify checksum and restore a logical backup snapshot into an empty target database.
 */
export async function restoreLogicalBackup(
  targetDb: DatabaseClient,
  snapshot: LogicalBackupSnapshot,
): Promise<{ checksumVerified: boolean; totalRowsRestored: number }> {
  const expectedChecksum = computeTablesChecksum(snapshot.tables);
  if (expectedChecksum !== snapshot.sha256) {
    throw new Error("Backup integrity check failed: SHA-256 checksum mismatch.");
  }

  await runMigrations(targetDb);

  // Query column types on target so JSONB / array / bytea columns bind cleanly
  const colMetaRes = await targetDb.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    udt_name: string;
  }>(
    `SELECT table_name, column_name, data_type, udt_name
       FROM information_schema.columns
      WHERE table_schema = 'public'`,
  );

  const colTypeMap = new Map<string, { dataType: string; udtName: string }>();
  for (const c of colMetaRes.rows) {
    colTypeMap.set(`${c.table_name}.${c.column_name}`, {
      dataType: c.data_type,
      udtName: c.udt_name,
    });
  }

  let totalRowsRestored = 0;

  await targetDb.transaction(async (tx) => {
    for (const table of BACKUP_TABLES_IN_ORDER) {
      const rows = snapshot.tables[table];
      if (!rows || rows.length === 0) continue;

      const columns = Object.keys(rows[0]!);
      const quotedCols = columns.map((c) => `"${c}"`).join(", ");

      for (const row of rows) {
        const values: unknown[] = [];
        const placeholders: string[] = [];

        columns.forEach((col, idx) => {
          const meta = colTypeMap.get(`${table}.${col}`);
          let val = row[col];

          if (val !== null && val !== undefined && meta) {
            if (meta.dataType === "jsonb" || meta.dataType === "json") {
              val = typeof val === "string" ? val : JSON.stringify(val);
              placeholders.push(`$${idx + 1}::${meta.dataType}`);
            } else if (meta.dataType === "bytea" && typeof val === "string" && val.startsWith("\\x")) {
              val = Buffer.from(val.slice(2), "hex");
              placeholders.push(`$${idx + 1}`);
            } else if (meta.dataType === "ARRAY") {
              placeholders.push(`$${idx + 1}`);
            } else {
              placeholders.push(`$${idx + 1}`);
            }
          } else {
            placeholders.push(`$${idx + 1}`);
          }
          values.push(val ?? null);
        });

        await tx.query(
          `INSERT INTO "${table}" (${quotedCols}) VALUES (${placeholders.join(", ")})`,
          values,
        );
        totalRowsRestored += 1;
      }
    }
  });

  return { checksumVerified: true, totalRowsRestored };
}

/**
 * End-to-end backup & restore verification drill:
 * 1. Exports sourceDb to checksummed snapshot
 * 2. Restores into a clean isolated targetDb
 * 3. Verifies 100% row-count parity across every table
 * 4. Verifies audit_log UPDATE/DELETE immutability trigger still blocks mutations after restore
 */
export async function runBackupRestoreDrill(
  sourceDb: DatabaseClient,
  targetDb: DatabaseClient,
): Promise<BackupRestoreDrillResult> {
  const startedAt = Date.now();
  const snapshot = await exportLogicalBackup(sourceDb);
  const { checksumVerified, totalRowsRestored } = await restoreLogicalBackup(targetDb, snapshot);

  const mismatches: Array<{ table: string; expected: number; actual: number }> = [];
  const tableNames = Object.keys(snapshot.tables);

  for (const table of tableNames) {
    const countRes = await targetDb.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "${table}"`,
    );
    const actual = Number(countRes.rows[0]?.count ?? 0);
    const expected = snapshot.rowCounts[table] ?? 0;
    if (actual !== expected) {
      mismatches.push({ table, expected, actual });
    }
  }

  // Verify audit_log immutability trigger on restored database
  let auditLogImmutableAfterRestore = false;
  const auditRowCount = snapshot.rowCounts["audit_log"] ?? 0;

  if (auditRowCount > 0) {
    let updateBlocked = false;
    let deleteBlocked = false;

    try {
      await targetDb.query(`UPDATE audit_log SET action = 'tampered'`);
    } catch {
      updateBlocked = true;
    }

    try {
      await targetDb.query(`DELETE FROM audit_log`);
    } catch {
      deleteBlocked = true;
    }

    auditLogImmutableAfterRestore = updateBlocked && deleteBlocked;
  } else {
    // Insert a probe row and verify mutation fails
    await targetDb.query(
      `INSERT INTO audit_log (action, entity_type, entity_id) VALUES ('drill.probe', 'system', 'drill')`,
    );
    try {
      await targetDb.query(`DELETE FROM audit_log WHERE action = 'drill.probe'`);
    } catch {
      auditLogImmutableAfterRestore = true;
    }
  }

  return {
    checksumVerified,
    totalTablesVerified: tableNames.length,
    totalRowsRestored,
    mismatches,
    auditLogImmutableAfterRestore,
    auditRowCount,
    durationMs: Date.now() - startedAt,
  };
}
