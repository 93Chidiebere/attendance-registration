import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { getLecturerOfferingIds, getUserDepartmentScopes } from "@/lib/auth/rbac";
import { getRuntimeConfig } from "@/lib/config/service";
import { DomainError } from "@/lib/sessions/service";
import {
  calculateAttendanceMetrics,
  calculateLecturerMetrics,
} from "@/lib/reports/calc";

export interface EligibilityReportRow {
  studentId: string;
  matricNo: string;
  studentName: string;
  studentEmail: string;
  studentLevel: number | null;
  studentDepartmentCode: string | null;
  offeringId: string;
  courseCode: string;
  courseTitle: string;
  courseDepartmentCode: string;
  section: string;
  registrationType: string;
  heldSessions: number;
  cancelledSessions: number;
  presentCount: number;
  lateCount: number;
  pendingCount: number;
  attendedCount: number;
  attendancePct: number;
  eligible: boolean;
  atRisk: boolean;
}

export async function getStudentEligibilityReport(
  db: DatabaseClient,
  actor: AuthenticatedUser,
  filters?: { offeringId?: string; departmentId?: string; level?: number },
): Promise<{
  eligibilityThresholdPct: number;
  earlyWarningThresholdPct: number;
  lateCountsFully: boolean;
  rows: EligibilityReportRow[];
}> {
  const cfg = await getRuntimeConfig(db);
  const clauses: string[] = ["r.status = 'registered'"];
  const params: unknown[] = [];

  if (actor.role === "lecturer") {
    const offeringIds = await getLecturerOfferingIds(db, actor.id);
    if (offeringIds.length === 0) {
      return {
        eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
        earlyWarningThresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
        lateCountsFully: cfg.LATE_COUNTS_FULLY,
        rows: [],
      };
    }
    params.push(offeringIds);
    clauses.push(`co.id = ANY($${params.length}::uuid[])`);
  } else if (actor.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, actor.id);
    if (deptIds.length === 0) {
      return {
        eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
        earlyWarningThresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
        lateCountsFully: cfg.LATE_COUNTS_FULLY,
        rows: [],
      };
    }
    params.push(deptIds);
    clauses.push(`c.department_id = ANY($${params.length}::uuid[])`);
  } else if (actor.role !== "admin" && actor.role !== "auditor") {
    throw new DomainError("FORBIDDEN", "Insufficient permissions to view eligibility reports.", 403);
  }

  if (filters?.offeringId) {
    params.push(filters.offeringId);
    clauses.push(`co.id = $${params.length}`);
  }
  if (filters?.departmentId) {
    params.push(filters.departmentId);
    clauses.push(`c.department_id = $${params.length}`);
  }
  if (filters?.level) {
    params.push(filters.level);
    clauses.push(`u.level = $${params.length}`);
  }

  const res = await db.query<{
    student_id: string;
    matric_no: string;
    student_name: string;
    student_email: string;
    student_level: number | null;
    student_department_code: string | null;
    offering_id: string;
    course_code: string;
    course_title: string;
    course_department_code: string;
    section: string;
    registration_type: string;
    held_sessions: number;
    cancelled_sessions: number;
    present_count: number;
    late_count: number;
    pending_count: number;
  }>(
    `SELECT u.id AS student_id,
            u.matric_or_staff_no AS matric_no,
            u.name AS student_name,
            u.email AS student_email,
            u.level AS student_level,
            sd.code AS student_department_code,
            co.id AS offering_id,
            c.code AS course_code,
            c.title AS course_title,
            cd.code AS course_department_code,
            co.section,
            r.registration_type,
            COUNT(DISTINCT cs.id) FILTER (WHERE cs.state IN ('open', 'closed'))::int AS held_sessions,
            COUNT(DISTINCT cs.id) FILTER (WHERE cs.state = 'cancelled')::int AS cancelled_sessions,
            COUNT(DISTINCT ar.id) FILTER (
              WHERE ar.status = 'present' AND cs.state IN ('open', 'closed')
            )::int AS present_count,
            COUNT(DISTINCT ar.id) FILTER (
              WHERE ar.status = 'late' AND cs.state IN ('open', 'closed')
            )::int AS late_count,
            COUNT(DISTINCT ar.id) FILTER (
              WHERE ar.status = 'pending_review' AND cs.state IN ('open', 'closed')
            )::int AS pending_count
       FROM registrations r
       JOIN users u ON u.id = r.student_id
       LEFT JOIN departments sd ON sd.id = u.department_id
       JOIN course_offerings co ON co.id = r.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN departments cd ON cd.id = c.department_id
       LEFT JOIN class_sessions cs ON cs.offering_id = co.id
       LEFT JOIN attendance_records ar
         ON ar.class_session_id = cs.id AND ar.student_id = r.student_id
      WHERE ${clauses.join(" AND ")}
      GROUP BY u.id, u.matric_or_staff_no, u.name, u.email, u.level, sd.code,
               co.id, c.code, c.title, cd.code, co.section, r.registration_type
      ORDER BY c.code ASC, u.matric_or_staff_no ASC`,
    params,
  );

  const rows: EligibilityReportRow[] = res.rows.map((r) => {
    const heldSessions = Number(r.held_sessions);
    const presentCount = Number(r.present_count);
    const lateCount = Number(r.late_count);
    const metrics = calculateAttendanceMetrics({
      heldSessions,
      presentCount,
      lateCount,
      lateCountsFully: cfg.LATE_COUNTS_FULLY,
      eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
      earlyWarningThresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
    });

    return {
      studentId: r.student_id,
      matricNo: r.matric_no,
      studentName: r.student_name,
      studentEmail: r.student_email,
      studentLevel: r.student_level,
      studentDepartmentCode: r.student_department_code,
      offeringId: r.offering_id,
      courseCode: r.course_code,
      courseTitle: r.course_title,
      courseDepartmentCode: r.course_department_code,
      section: r.section,
      registrationType: r.registration_type,
      heldSessions,
      cancelledSessions: Number(r.cancelled_sessions),
      presentCount,
      lateCount,
      pendingCount: Number(r.pending_count),
      attendedCount: metrics.attendedCount,
      attendancePct: metrics.attendancePct,
      eligible: metrics.eligible,
      atRisk: metrics.atRisk,
    };
  });

  return {
    eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
    earlyWarningThresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
    lateCountsFully: cfg.LATE_COUNTS_FULLY,
    rows,
  };
}

export interface LecturerAccountabilityRow {
  lecturerId: string;
  staffNo: string;
  lecturerName: string;
  departmentCode: string;
  courseCode: string;
  courseTitle: string;
  offeringId: string;
  scheduledFuture: number;
  heldSessions: number;
  missedSessions: number;
  cancelledSessions: number;
  rescheduledSessions: number;
  unauthorisedSessions: number;
  expectedSessions: number;
  heldVsScheduledPct: number;
  avgOpenDelayMin: number | null;
  punctualStartPct: number | null;
  lecturerAbsentReports: number;
}

export async function getLecturerAccountabilityReport(
  db: DatabaseClient,
  actor: AuthenticatedUser,
  filters?: { departmentId?: string },
): Promise<LecturerAccountabilityRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (actor.role === "lecturer") {
    params.push(actor.id);
    clauses.push(`cs.lecturer_id = $${params.length}`);
  } else if (actor.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, actor.id);
    if (deptIds.length === 0) return [];
    params.push(deptIds);
    clauses.push(`c.department_id = ANY($${params.length}::uuid[])`);
  } else if (actor.role !== "admin" && actor.role !== "auditor") {
    throw new DomainError(
      "FORBIDDEN",
      "Insufficient permissions to view lecturer accountability reports.",
      403,
    );
  }

  if (filters?.departmentId) {
    params.push(filters.departmentId);
    clauses.push(`c.department_id = $${params.length}`);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const res = await db.query<{
    lecturer_id: string;
    staff_no: string;
    lecturer_name: string;
    department_code: string;
    course_code: string;
    course_title: string;
    offering_id: string;
    state: string;
    authorised: boolean;
    scheduled_start: string | Date;
    opened_at: string | Date | null;
    absent_reports: number;
  }>(
    `SELECT u.id AS lecturer_id,
            u.matric_or_staff_no AS staff_no,
            u.name AS lecturer_name,
            d.code AS department_code,
            c.code AS course_code,
            c.title AS course_title,
            co.id AS offering_id,
            cs.state,
            cs.authorised,
            cs.scheduled_start,
            cs.opened_at,
            COUNT(lar.id)::int AS absent_reports
       FROM class_sessions cs
       JOIN users u ON u.id = cs.lecturer_id
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN departments d ON d.id = c.department_id
       LEFT JOIN lecturer_absent_reports lar ON lar.class_session_id = cs.id
       ${where}
      GROUP BY u.id, u.matric_or_staff_no, u.name, d.code, c.code, c.title,
               co.id, cs.id, cs.state, cs.authorised, cs.scheduled_start, cs.opened_at
      ORDER BY d.code ASC, c.code ASC, u.name ASC`,
    params,
  );

  // Aggregate per (lecturer, offering) cleanly in memory for exact punctuality stats
  const grouped = new Map<
    string,
    {
      lecturerId: string;
      staffNo: string;
      lecturerName: string;
      departmentCode: string;
      courseCode: string;
      courseTitle: string;
      offeringId: string;
      scheduledFuture: number;
      heldSessions: number;
      missedSessions: number;
      cancelledSessions: number;
      rescheduledSessions: number;
      unauthorisedSessions: number;
      openDelays: number[];
      lecturerAbsentReports: number;
    }
  >();

  for (const row of res.rows) {
    const key = `${row.lecturer_id}::${row.offering_id}`;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = {
        lecturerId: row.lecturer_id,
        staffNo: row.staff_no,
        lecturerName: row.lecturer_name,
        departmentCode: row.department_code,
        courseCode: row.course_code,
        courseTitle: row.course_title,
        offeringId: row.offering_id,
        scheduledFuture: 0,
        heldSessions: 0,
        missedSessions: 0,
        cancelledSessions: 0,
        rescheduledSessions: 0,
        unauthorisedSessions: 0,
        openDelays: [],
        lecturerAbsentReports: 0,
      };
      grouped.set(key, bucket);
    }

    if (row.state === "scheduled") bucket.scheduledFuture++;
    else if (row.state === "open" || row.state === "closed") {
      bucket.heldSessions++;
      if (row.opened_at) {
        const delayMin =
          (new Date(row.opened_at).getTime() - new Date(row.scheduled_start).getTime()) / 60_000;
        bucket.openDelays.push(delayMin);
      }
    } else if (row.state === "missed") bucket.missedSessions++;
    else if (row.state === "cancelled") bucket.cancelledSessions++;
    else if (row.state === "rescheduled") bucket.rescheduledSessions++;

    if (!row.authorised) bucket.unauthorisedSessions++;
    bucket.lecturerAbsentReports += Number(row.absent_reports);
  }

  return Array.from(grouped.values()).map((g) => {
    const calc = calculateLecturerMetrics({
      heldSessions: g.heldSessions,
      missedSessions: g.missedSessions,
      cancelledSessions: g.cancelledSessions,
      unauthorisedSessions: g.unauthorisedSessions,
      openDelaysMinutes: g.openDelays,
    });
    return {
      lecturerId: g.lecturerId,
      staffNo: g.staffNo,
      lecturerName: g.lecturerName,
      departmentCode: g.departmentCode,
      courseCode: g.courseCode,
      courseTitle: g.courseTitle,
      offeringId: g.offeringId,
      scheduledFuture: g.scheduledFuture,
      heldSessions: g.heldSessions,
      missedSessions: g.missedSessions,
      cancelledSessions: g.cancelledSessions,
      rescheduledSessions: g.rescheduledSessions,
      unauthorisedSessions: g.unauthorisedSessions,
      expectedSessions: calc.expectedSessions,
      heldVsScheduledPct: calc.heldVsScheduledPct,
      avgOpenDelayMin: calc.avgOpenDelayMin,
      punctualStartPct: calc.punctualStartPct,
      lecturerAbsentReports: g.lecturerAbsentReports,
    };
  });
}

export async function queryAuditLog(
  db: DatabaseClient,
  actor: AuthenticatedUser,
  filters?: { action?: string; entityType?: string; limit?: number },
) {
  if (actor.role !== "admin" && actor.role !== "auditor") {
    throw new DomainError("FORBIDDEN", "Audit log access is restricted to Admin and Auditor.", 403);
  }

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters?.action) {
    params.push(filters.action);
    clauses.push(`al.action = $${params.length}`);
  }
  if (filters?.entityType) {
    params.push(filters.entityType);
    clauses.push(`al.entity_type = $${params.length}`);
  }

  const limit = Math.min(200, Math.max(1, filters?.limit ?? 100));
  params.push(limit);

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const res = await db.query(
    `SELECT al.id, al.actor_id, u.name AS actor_name, u.matric_or_staff_no AS actor_id_no,
            al.action, al.entity_type, al.entity_id, al.before, al.after, al.ip,
            al.at::text AS at
       FROM audit_log al
       LEFT JOIN users u ON u.id = al.actor_id
       ${where}
      ORDER BY al.at DESC
      LIMIT $${params.length}`,
    params,
  );
  return res.rows;
}
