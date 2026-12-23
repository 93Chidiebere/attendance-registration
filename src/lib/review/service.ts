import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { canAccessDepartment, getUserDepartmentScopes } from "@/lib/auth/rbac";
import { DomainError, isLecturerAssignedToOffering } from "@/lib/sessions/service";
import { writeAuditLog } from "@/lib/audit/logger";
import type { AttendanceStatus } from "@/lib/attendance/rules";

export interface ReviewQueueRecord {
  id: string;
  class_session_id: string;
  student_id: string;
  matric_no: string;
  student_name: string;
  status: AttendanceStatus;
  checked_in_at: string;
  proximity_confidence: string;
  network_matched: boolean;
  gps_accuracy_m: number | null;
  distance_to_venue_m: number | null;
  flags: string[];
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  course_code: string;
  course_title: string;
  department_code: string;
  venue_name: string;
  session_date: string;
}

export async function getReviewQueue(
  db: DatabaseClient,
  actor: AuthenticatedUser,
  options?: { status?: "pending_review" | "rejected" | "all" },
): Promise<ReviewQueueRecord[]> {
  const statusFilter = options?.status ?? "pending_review";
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (statusFilter === "pending_review") {
    clauses.push(`ar.status = 'pending_review'`);
  } else if (statusFilter === "rejected") {
    clauses.push(`ar.status = 'rejected'`);
  } else {
    clauses.push(`(ar.status IN ('pending_review', 'rejected') OR cardinality(ar.flags) > 0)`);
  }

  if (actor.role === "lecturer") {
    params.push(actor.id);
    clauses.push(`(
      cs.lecturer_id = $${params.length}
      OR EXISTS (
        SELECT 1 FROM offering_lecturers ol
         WHERE ol.offering_id = cs.offering_id AND ol.lecturer_id = $${params.length}
      )
    )`);
  } else if (actor.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, actor.id);
    if (deptIds.length === 0) return [];
    params.push(deptIds);
    clauses.push(`c.department_id = ANY($${params.length}::uuid[])`);
  } else if (actor.role !== "admin" && actor.role !== "auditor") {
    throw new DomainError("FORBIDDEN", "Insufficient permissions to view review queue.", 403);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const res = await db.query<ReviewQueueRecord>(
    `SELECT ar.id, ar.class_session_id, ar.student_id,
            u.matric_or_staff_no AS matric_no, u.name AS student_name,
            ar.status, ar.checked_in_at::text AS checked_in_at,
            ar.proximity_confidence, ar.network_matched,
            ar.gps_accuracy_m, ar.distance_to_venue_m,
            ar.flags, ar.review_note, ar.reviewed_by, ar.reviewed_at::text AS reviewed_at,
            c.code AS course_code, c.title AS course_title,
            d.code AS department_code,
            v.name AS venue_name,
            cs.session_date::text AS session_date
       FROM attendance_records ar
       JOIN users u ON u.id = ar.student_id
       JOIN class_sessions cs ON cs.id = ar.class_session_id
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN departments d ON d.id = c.department_id
       JOIN venues v ON v.id = cs.venue_id
       ${where}
      ORDER BY ar.checked_in_at DESC
      LIMIT 150`,
    params,
  );

  return res.rows;
}

export type ReviewDecision = "present" | "late" | "rejected";

/**
 * Resolve a flagged / pending_review attendance record (Section 6.2, 11 & 12).
 * Enforces strict lecturer (own offering) and HOD (own department) RBAC boundaries.
 */
export async function decideReviewRecord(
  db: DatabaseClient,
  params: {
    recordId: string;
    decision: ReviewDecision;
    note?: string;
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();

  const recRes = await db.query<{
    id: string;
    class_session_id: string;
    student_id: string;
    status: AttendanceStatus;
    flags: string[];
    offering_id: string;
    lecturer_id: string;
    department_id: string;
    course_code: string;
  }>(
    `SELECT ar.id, ar.class_session_id, ar.student_id, ar.status, ar.flags,
            cs.offering_id, cs.lecturer_id, c.department_id, c.code AS course_code
       FROM attendance_records ar
       JOIN class_sessions cs ON cs.id = ar.class_session_id
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE ar.id = $1`,
    [params.recordId],
  );
  const rec = recRes.rows[0];
  if (!rec) {
    throw new DomainError("NOT_FOUND", "Attendance record not found.", 404);
  }

  if (params.actor.role === "admin") {
    // Allowed
  } else if (params.actor.role === "hod") {
    const ok = await canAccessDepartment(db, params.actor, rec.department_id);
    if (!ok) {
      throw new DomainError(
        "FORBIDDEN",
        "You can only review flagged scans within your own department.",
        403,
      );
    }
  } else if (params.actor.role === "lecturer") {
    const ok =
      rec.lecturer_id === params.actor.id ||
      (await isLecturerAssignedToOffering(db, rec.offering_id, params.actor.id));
    if (!ok) {
      throw new DomainError(
        "FORBIDDEN",
        "You can only review flagged scans for your own class sessions.",
        403,
      );
    }
  } else {
    throw new DomainError("FORBIDDEN", "You do not have permission to resolve review items.", 403);
  }

  return db.transaction(async (tx) => {
    const updatedRes = await tx.query(
      `UPDATE attendance_records
          SET status = $2,
              reviewed_by = $3,
              reviewed_at = $4,
              review_note = COALESCE($5, review_note)
        WHERE id = $1
        RETURNING id, class_session_id, student_id, status, checked_in_at::text AS checked_in_at,
                  proximity_confidence, network_matched, flags, reviewed_by, reviewed_at::text AS reviewed_at, review_note`,
      [rec.id, params.decision, params.actor.id, now.toISOString(), params.note ?? null],
    );
    const updated = updatedRes.rows[0]!;

    await tx.query(
      `INSERT INTO notifications (user_id, channel, type, payload)
       VALUES ($1, 'in_app', 'attendance.review_resolved', $2::jsonb)`,
      [
        rec.student_id,
        JSON.stringify({
          recordId: rec.id,
          courseCode: rec.course_code,
          previousStatus: rec.status,
          newStatus: params.decision,
          note: params.note ?? null,
        }),
      ],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "review.decision",
      entityType: "attendance_record",
      entityId: rec.id,
      before: { status: rec.status, flags: rec.flags },
      after: {
        status: params.decision,
        reviewed_by: params.actor.id,
        reviewed_at: now.toISOString(),
        review_note: params.note ?? null,
      },
      ip: params.ip,
    });

    return updated;
  });
}
