import type { DatabaseClient } from "@/lib/db/client";

const FORBIDDEN_KEYS = new Set([
  "password",
  "token",
  "secret",
  "sessionsecret",
  "session_secret",
  "rawframe",
  "raw_frame",
  "frames",
  "faceframes",
  "embedding",
  "cookie",
  "authorization",
]);

export function sanitizeAuditPayload(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditPayload(item));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeAuditPayload(v);
      }
    }
    return out;
  }
  return value;
}

export interface AuditEntryInput {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip?: string | null;
}

export interface AuditLogRecord {
  id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  at: string;
}

export async function writeAuditLog(
  db: DatabaseClient,
  entry: AuditEntryInput,
): Promise<AuditLogRecord> {
  const before = entry.before ? sanitizeAuditPayload(entry.before) : null;
  const after = entry.after ? sanitizeAuditPayload(entry.after) : null;

  const res = await db.query<AuditLogRecord>(
    `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, before, after, ip)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
     RETURNING id, actor_id, action, entity_type, entity_id, before, after, ip, at`,
    [
      entry.actorId ?? null,
      entry.action,
      entry.entityType,
      entry.entityId,
      before === null ? null : JSON.stringify(before),
      after === null ? null : JSON.stringify(after),
      entry.ip ?? null,
    ],
  );

  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to persist audit_log entry");
  }
  return row;
}
