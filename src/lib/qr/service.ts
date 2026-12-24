import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { getRuntimeConfig } from "@/lib/config/service";
import { DomainError, isLecturerAssignedToOffering } from "@/lib/sessions/service";
import { issueQrToken } from "@/lib/qr/tokens";
import type { ClassSessionState } from "@/lib/sessions/state-machine";

export interface SessionQrSnapshot {
  sessionId: string;
  state: ClassSessionState;
  authorised: boolean;
  courseCode: string;
  courseTitle: string;
  section: string;
  venueName: string;
  venueBuilding: string;
  token: string;
  bucket: number;
  ttlSeconds: number;
  serverTimeUtc: string;
  nextRotationAtUtc: string;
  remainingSeconds: number;
  checkedInCount: number;
  qrTokensIssued: number;
}

interface SessionSecretRow {
  id: string;
  offering_id: string;
  lecturer_id: string;
  state: ClassSessionState;
  authorised: boolean;
  session_secret: string;
  qr_tokens_issued: number;
  course_code: string;
  course_title: string;
  section: string;
  venue_name: string;
  venue_building: string;
}

export async function authorizeLecturerForSessionQr(
  db: DatabaseClient,
  sessionId: string,
  user: AuthenticatedUser,
): Promise<SessionSecretRow> {
  const res = await db.query<SessionSecretRow>(
    `SELECT cs.id, cs.offering_id, cs.lecturer_id, cs.state, cs.authorised,
            cs.session_secret, cs.qr_tokens_issued,
            c.code AS course_code, c.title AS course_title, co.section,
            v.name AS venue_name, v.building AS venue_building
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN venues v ON v.id = cs.venue_id
      WHERE cs.id = $1`,
    [sessionId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", "Class session not found.", 404);
  }

  if (user.role !== "admin") {
    if (user.role !== "lecturer" && user.role !== "hod") {
      throw new DomainError("FORBIDDEN", "Only the assigned lecturer can display the QR code.", 403);
    }
    const isAssigned =
      row.lecturer_id === user.id ||
      (await isLecturerAssignedToOffering(db, row.offering_id, user.id));
    if (!isAssigned) {
      throw new DomainError(
        "FORBIDDEN",
        "You cannot view or display the QR stream for another lecturer's session.",
        403,
      );
    }
  }

  return row;
}

export async function getCheckedInCountSafe(db: DatabaseClient, sessionId: string): Promise<number> {
  try {
    const res = await db.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c
         FROM attendance_records
        WHERE class_session_id = $1
          AND status IN ('present', 'late', 'pending_review')`,
      [sessionId],
    );
    return Number(res.rows[0]?.c ?? 0);
  } catch {
    // attendance_records table is created in Phase 4; return 0 cleanly in Phase 3
    return 0;
  }
}

/**
 * Issue a live rotating QR token snapshot for an open class session and increment
 * qr_tokens_issued counter. NEVER returns session_secret.
 */
export async function issueSessionQrSnapshot(
  db: DatabaseClient,
  params: {
    sessionId: string;
    user: AuthenticatedUser;
    nowMs?: number;
  },
): Promise<SessionQrSnapshot> {
  const row = await authorizeLecturerForSessionQr(db, params.sessionId, params.user);

  if (row.state !== "open") {
    throw new DomainError(
      "SESSION_CLOSED",
      `QR display is only available while the session is open (current state: "${row.state}").`,
      409,
      { state: row.state },
    );
  }

  const cfg = await getRuntimeConfig(db);
  const nowMs = params.nowMs ?? Date.now();
  const issued = issueQrToken({
    sessionId: row.id,
    sessionSecret: row.session_secret,
    ttlSeconds: cfg.TOKEN_TTL_SECONDS,
    nowMs,
  });

  const [counterRes, checkedInCount] = await Promise.all([
    db.query<{ qr_tokens_issued: number }>(
      `UPDATE class_sessions
          SET qr_tokens_issued = qr_tokens_issued + 1
        WHERE id = $1
        RETURNING qr_tokens_issued`,
      [row.id],
    ),
    getCheckedInCountSafe(db, row.id),
  ]);

  return {
    sessionId: row.id,
    state: row.state,
    authorised: row.authorised,
    courseCode: row.course_code,
    courseTitle: row.course_title,
    section: row.section,
    venueName: row.venue_name,
    venueBuilding: row.venue_building,
    token: issued.payload,
    bucket: issued.bucket,
    ttlSeconds: issued.ttlSeconds,
    serverTimeUtc: new Date(nowMs).toISOString(),
    nextRotationAtUtc: new Date(issued.bucketExpiresAtSec * 1000).toISOString(),
    remainingSeconds: issued.remainingSeconds,
    checkedInCount,
    qrTokensIssued: Number(counterRes.rows[0]?.qr_tokens_issued ?? row.qr_tokens_issued + 1),
  };
}
