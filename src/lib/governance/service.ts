import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { canAccessDepartment, getUserDepartmentScopes } from "@/lib/auth/rbac";
import { getRuntimeConfig } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import { DomainError, isLecturerAssignedToOffering } from "@/lib/sessions/service";
import { runProximityVerification } from "@/lib/proximity/policy";
import type { ClientProximityPayload, VenueProximityTarget } from "@/lib/proximity/types";

export const OVERRIDE_REASON_CODES = [
  "lost_phone",
  "dead_battery",
  "technical_failure",
  "non_biometric_verified",
  "medical_exception",
  "other",
] as const;
export type OverrideReasonCode = (typeof OVERRIDE_REASON_CODES)[number];

async function notifyDepartmentHods(
  tx: DatabaseClient,
  departmentId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const hods = await tx.query<{ id: string }>(
    `SELECT DISTINCT u.id
       FROM users u
       LEFT JOIN roles_assignments ra
         ON ra.user_id = u.id AND ra.role = 'hod' AND ra.scope_type = 'department'
      WHERE u.status = 'active'
        AND (ra.scope_id = $1 OR (u.role = 'hod' AND u.department_id = $1))`,
    [departmentId],
  );
  for (const h of hods.rows) {
    await tx.query(
      `INSERT INTO notifications (user_id, channel, type, payload)
       VALUES ($1, 'in_app', $2, $3::jsonb)`,
      [h.id, type, JSON.stringify(payload)],
    );
  }
}

/**
 * Individual reason-coded manual override (Section 6.5 & 7.5 — NO bulk-mark).
 * Enforces OVERRIDE_CAP_PER_STUDENT_SEMESTER: above cap requires HOD approval.
 */
export async function requestManualOverride(
  db: DatabaseClient,
  params: {
    sessionId: string;
    studentIdOrMatric: string;
    reasonCode: OverrideReasonCode;
    note?: string;
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();

  const sessRes = await db.query<{
    id: string;
    offering_id: string;
    lecturer_id: string;
    state: string;
    semester_id: string;
    department_id: string;
    course_code: string;
  }>(
    `SELECT cs.id, cs.offering_id, cs.lecturer_id, cs.state,
            co.semester_id, c.department_id, c.code AS course_code
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE cs.id = $1`,
    [params.sessionId],
  );
  const session = sessRes.rows[0];
  if (!session) throw new DomainError("NOT_FOUND", "Class session not found.", 404);

  if (params.actor.role !== "admin") {
    const isAssigned =
      session.lecturer_id === params.actor.id ||
      (await isLecturerAssignedToOffering(db, session.offering_id, params.actor.id));
    if (!isAssigned) {
      throw new DomainError(
        "FORBIDDEN",
        "You can only issue manual overrides for your own class sessions.",
        403,
      );
    }
  }

  if (session.state !== "open" && session.state !== "closed") {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Overrides are only allowed on open or closed sessions (current state: "${session.state}").`,
      409,
    );
  }

  // Resolve student by UUID or matric number
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    params.studentIdOrMatric.trim(),
  );
  const studentRes = await db.query<{ id: string; matric_or_staff_no: string; name: string }>(
    isUuid
      ? `SELECT id, matric_or_staff_no, name FROM users WHERE id = $1 AND role IN ('student', 'course_rep')`
      : `SELECT id, matric_or_staff_no, name FROM users WHERE UPPER(matric_or_staff_no) = UPPER($1) AND role IN ('student', 'course_rep')`,
    [params.studentIdOrMatric.trim()],
  );
  const student = studentRes.rows[0];
  if (!student) {
    throw new DomainError("NOT_FOUND", "Student not found.", 404);
  }

  // Must be registered for this offering
  const regRes = await db.query<{ id: string }>(
    `SELECT id FROM registrations WHERE offering_id = $1 AND student_id = $2 AND status = 'registered'`,
    [session.offering_id, student.id],
  );
  if (regRes.rows.length === 0) {
    throw new DomainError(
      "NOT_REGISTERED",
      `${student.matric_or_staff_no} is not registered for ${session.course_code}.`,
      403,
    );
  }

  const cfg = await getRuntimeConfig(db);

  // Count prior overrides for this student in the same semester
  const countRes = await db.query<{ c: number }>(
    `SELECT COUNT(*)::int AS c
       FROM manual_overrides
      WHERE student_id = $1
        AND semester_id = $2
        AND status IN ('approved', 'pending_hod_approval')`,
    [student.id, session.semester_id],
  );
  const usedInSemester = Number(countRes.rows[0]?.c ?? 0);
  const cap = cfg.OVERRIDE_CAP_PER_STUDENT_SEMESTER;
  const aboveCap = usedInSemester >= cap;

  const overrideStatus = aboveCap ? "pending_hod_approval" : "approved";
  const recordStatus = aboveCap ? "pending_review" : "present";
  const recordFlags = aboveCap ? ["manual_override", "override_above_cap"] : ["manual_override"];

  return db.transaction(async (tx) => {
    // Upsert attendance_record with verification_method='override'
    const recRes = await tx.query<{ id: string; status: string }>(
      `INSERT INTO attendance_records (
         class_session_id, student_id, status, checked_in_at,
         proximity_confidence, network_matched, verification_method, flags,
         reviewed_by, reviewed_at, review_note
       )
       VALUES ($1, $2, $3, $4, 'high', FALSE, 'override', $5, $6, $7, $8)
       ON CONFLICT (class_session_id, student_id)
       DO UPDATE SET
         status = EXCLUDED.status,
         verification_method = 'override',
         flags = EXCLUDED.flags,
         reviewed_by = EXCLUDED.reviewed_by,
         reviewed_at = EXCLUDED.reviewed_at,
         review_note = EXCLUDED.review_note,
         updated_at = NOW()
       RETURNING id, status`,
      [
        session.id,
        student.id,
        recordStatus,
        now.toISOString(),
        recordFlags,
        aboveCap ? null : params.actor.id,
        aboveCap ? null : now.toISOString(),
        params.note ?? `Manual override (${params.reasonCode})`,
      ],
    );
    const record = recRes.rows[0]!;

    const ovRes = await tx.query<{
      id: string;
      status: string;
      reason_code: string;
      note: string | null;
    }>(
      `INSERT INTO manual_overrides (
         record_id, class_session_id, student_id, semester_id, requested_by,
         reason_code, note, status, approved_by, decided_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, status, reason_code, note`,
      [
        record.id,
        session.id,
        student.id,
        session.semester_id,
        params.actor.id,
        params.reasonCode,
        params.note ?? null,
        overrideStatus,
        aboveCap ? null : params.actor.id,
        aboveCap ? null : now.toISOString(),
      ],
    );
    const overrideRow = ovRes.rows[0]!;

    if (aboveCap) {
      await notifyDepartmentHods(tx, session.department_id, "override.hod_approval_required", {
        overrideId: overrideRow.id,
        studentMatric: student.matric_or_staff_no,
        studentName: student.name,
        courseCode: session.course_code,
        reasonCode: params.reasonCode,
        usedInSemester,
        cap,
      });
    }

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: aboveCap ? "override.pending_hod_approval" : "override.approved",
      entityType: "manual_override",
      entityId: overrideRow.id,
      after: {
        record_id: record.id,
        class_session_id: session.id,
        student_id: student.id,
        reason_code: params.reasonCode,
        status: overrideStatus,
        used_in_semester: usedInSemester + 1,
        cap,
      },
      ip: params.ip,
    });

    return {
      override: overrideRow,
      record,
      aboveCap,
      usedInSemester: usedInSemester + 1,
      cap,
      message: aboveCap
        ? `${student.name} has exceeded the semester override cap (${cap}). Override queued for HOD approval.`
        : `${student.name} marked Present via manual override (${params.reasonCode}).`,
    };
  });
}

export async function listManualOverrides(db: DatabaseClient, actor: AuthenticatedUser) {
  const baseSelect = `
    SELECT mo.id, mo.record_id, mo.class_session_id, mo.student_id, mo.reason_code,
           mo.note, mo.status, mo.decision_note, mo.created_at::text AS created_at,
           mo.decided_at::text AS decided_at,
           st.matric_or_staff_no AS student_matric, st.name AS student_name,
           req.name AS requested_by_name,
           c.code AS course_code, d.code AS department_code,
           cs.session_date::text AS session_date
      FROM manual_overrides mo
      JOIN users st ON st.id = mo.student_id
      JOIN users req ON req.id = mo.requested_by
      JOIN class_sessions cs ON cs.id = mo.class_session_id
      JOIN course_offerings co ON co.id = cs.offering_id
      JOIN courses c ON c.id = co.course_id
      JOIN departments d ON d.id = c.department_id`;

  if (actor.role === "admin" || actor.role === "auditor") {
    return (await db.query(`${baseSelect} ORDER BY mo.created_at DESC LIMIT 100`)).rows;
  }
  if (actor.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, actor.id);
    if (deptIds.length === 0) return [];
    return (
      await db.query(
        `${baseSelect} WHERE c.department_id = ANY($1::uuid[]) ORDER BY mo.created_at DESC LIMIT 100`,
        [deptIds],
      )
    ).rows;
  }
  if (actor.role === "lecturer") {
    return (
      await db.query(
        `${baseSelect} WHERE mo.requested_by = $1 ORDER BY mo.created_at DESC LIMIT 100`,
        [actor.id],
      )
    ).rows;
  }
  throw new DomainError("FORBIDDEN", "Insufficient permissions.", 403);
}

export async function decideManualOverride(
  db: DatabaseClient,
  params: {
    overrideId: string;
    decision: "approved" | "rejected";
    decisionNote?: string;
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const res = await db.query<{
    id: string;
    record_id: string;
    student_id: string;
    requested_by: string;
    status: string;
    department_id: string;
    course_code: string;
  }>(
    `SELECT mo.id, mo.record_id, mo.student_id, mo.requested_by, mo.status,
            c.department_id, c.code AS course_code
       FROM manual_overrides mo
       JOIN class_sessions cs ON cs.id = mo.class_session_id
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE mo.id = $1`,
    [params.overrideId],
  );
  const ov = res.rows[0];
  if (!ov) throw new DomainError("NOT_FOUND", "Manual override request not found.", 404);

  const allowed =
    params.actor.role === "admin" ||
    (params.actor.role === "hod" && (await canAccessDepartment(db, params.actor, ov.department_id)));
  if (!allowed) {
    throw new DomainError(
      "FORBIDDEN",
      "Only the department HOD or Admin can decide above-cap overrides.",
      403,
    );
  }

  if (ov.status !== "pending_hod_approval") {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Override is already "${ov.status}".`,
      409,
    );
  }

  const nextRecStatus = params.decision === "approved" ? "present" : "rejected";

  return db.transaction(async (tx) => {
    const updOv = await tx.query(
      `UPDATE manual_overrides
          SET status = $2,
              approved_by = $3,
              decided_at = $4,
              decision_note = $5
        WHERE id = $1
        RETURNING *`,
      [ov.id, params.decision, params.actor.id, now.toISOString(), params.decisionNote ?? null],
    );

    await tx.query(
      `UPDATE attendance_records
          SET status = $2,
              reviewed_by = $3,
              reviewed_at = $4,
              review_note = COALESCE($5, review_note)
        WHERE id = $1`,
      [ov.record_id, nextRecStatus, params.actor.id, now.toISOString(), params.decisionNote ?? null],
    );

    await tx.query(
      `INSERT INTO notifications (user_id, channel, type, payload)
       VALUES ($1, 'in_app', 'override.decided', $2::jsonb)`,
      [
        ov.student_id,
        JSON.stringify({
          overrideId: ov.id,
          courseCode: ov.course_code,
          decision: params.decision,
        }),
      ],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: `override.hod_${params.decision}`,
      entityType: "manual_override",
      entityId: ov.id,
      before: { status: ov.status },
      after: { status: params.decision, record_status: nextRecStatus, decision_note: params.decisionNote ?? null },
      ip: params.ip,
    });

    return updOv.rows[0]!;
  });
}

/**
 * Student submits a dispute on their own rejected or flagged attendance record (Section 6.6).
 */
export async function submitAttendanceDispute(
  db: DatabaseClient,
  params: {
    recordId: string;
    note?: string;
    student: AuthenticatedUser;
    ip: string;
  },
) {
  const recRes = await db.query<{
    id: string;
    student_id: string;
    status: string;
    flags: string[];
    department_id: string;
    lecturer_id: string;
    course_code: string;
  }>(
    `SELECT ar.id, ar.student_id, ar.status, ar.flags,
            c.department_id, cs.lecturer_id, c.code AS course_code
       FROM attendance_records ar
       JOIN class_sessions cs ON cs.id = ar.class_session_id
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE ar.id = $1`,
    [params.recordId],
  );
  const rec = recRes.rows[0];
  if (!rec) throw new DomainError("NOT_FOUND", "Attendance record not found.", 404);
  if (rec.student_id !== params.student.id) {
    throw new DomainError("FORBIDDEN", "You can only dispute your own attendance records.", 403);
  }
  if (rec.status !== "rejected" && rec.status !== "pending_review" && rec.flags.length === 0) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Only rejected or flagged attendance records can be disputed.",
      400,
    );
  }

  return db.transaction(async (tx) => {
    try {
      const ins = await tx.query<{ id: string; status: string; note: string | null }>(
        `INSERT INTO disputes (record_id, student_id, note, status)
         VALUES ($1, $2, $3, 'submitted')
         RETURNING id, record_id, student_id, note, status, created_at::text AS created_at`,
        [rec.id, params.student.id, params.note ?? null],
      );
      const dispute = ins.rows[0]!;

      await tx.query(
        `INSERT INTO notifications (user_id, channel, type, payload)
         VALUES ($1, 'in_app', 'dispute.submitted', $2::jsonb)`,
        [
          rec.lecturer_id,
          JSON.stringify({
            disputeId: dispute.id,
            recordId: rec.id,
            courseCode: rec.course_code,
            studentMatric: params.student.matricOrStaffNo,
          }),
        ],
      );
      await notifyDepartmentHods(tx, rec.department_id, "dispute.submitted", {
        disputeId: dispute.id,
        recordId: rec.id,
        courseCode: rec.course_code,
        studentMatric: params.student.matricOrStaffNo,
      });

      await writeAuditLog(tx, {
        actorId: params.student.id,
        action: "dispute.submitted",
        entityType: "dispute",
        entityId: dispute.id,
        after: { record_id: rec.id, note: params.note ?? null },
        ip: params.ip,
      });

      return dispute;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("unique") || msg.includes("duplicate")) {
        throw new DomainError(
          "CONFLICT",
          "An active dispute already exists for this attendance record.",
          409,
        );
      }
      throw err;
    }
  });
}

export async function listDisputes(db: DatabaseClient, actor: AuthenticatedUser) {
  const baseSelect = `
    SELECT dp.id, dp.record_id, dp.student_id, dp.note, dp.status,
           dp.decision_note, dp.decided_at::text AS decided_at, dp.created_at::text AS created_at,
           st.matric_or_staff_no AS student_matric, st.name AS student_name,
           ar.status AS record_status, ar.flags AS record_flags,
           c.code AS course_code, d.code AS department_code,
           cs.session_date::text AS session_date
      FROM disputes dp
      JOIN users st ON st.id = dp.student_id
      JOIN attendance_records ar ON ar.id = dp.record_id
      JOIN class_sessions cs ON cs.id = ar.class_session_id
      JOIN course_offerings co ON co.id = cs.offering_id
      JOIN courses c ON c.id = co.course_id
      JOIN departments d ON d.id = c.department_id`;

  if (actor.role === "admin" || actor.role === "auditor") {
    return (await db.query(`${baseSelect} ORDER BY dp.created_at DESC LIMIT 100`)).rows;
  }
  if (actor.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, actor.id);
    if (deptIds.length === 0) return [];
    return (
      await db.query(
        `${baseSelect} WHERE c.department_id = ANY($1::uuid[]) ORDER BY dp.created_at DESC LIMIT 100`,
        [deptIds],
      )
    ).rows;
  }
  if (actor.role === "lecturer") {
    return (
      await db.query(
        `${baseSelect}
          WHERE cs.lecturer_id = $1
             OR EXISTS (
               SELECT 1 FROM offering_lecturers ol
                WHERE ol.offering_id = cs.offering_id AND ol.lecturer_id = $1
             )
          ORDER BY dp.created_at DESC LIMIT 100`,
        [actor.id],
      )
    ).rows;
  }
  // Student sees own disputes
  return (
    await db.query(`${baseSelect} WHERE dp.student_id = $1 ORDER BY dp.created_at DESC LIMIT 50`, [
      actor.id,
    ])
  ).rows;
}

export async function decideDispute(
  db: DatabaseClient,
  params: {
    disputeId: string;
    decision: "resolved_present" | "resolved_late" | "rejected";
    decisionNote?: string;
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const res = await db.query<{
    id: string;
    record_id: string;
    student_id: string;
    status: string;
    offering_id: string;
    lecturer_id: string;
    department_id: string;
    course_code: string;
  }>(
    `SELECT dp.id, dp.record_id, dp.student_id, dp.status,
            cs.offering_id, cs.lecturer_id, c.department_id, c.code AS course_code
       FROM disputes dp
       JOIN attendance_records ar ON ar.id = dp.record_id
       JOIN class_sessions cs ON cs.id = ar.class_session_id
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE dp.id = $1`,
    [params.disputeId],
  );
  const dp = res.rows[0];
  if (!dp) throw new DomainError("NOT_FOUND", "Dispute not found.", 404);

  if (params.actor.role === "admin") {
    // allowed
  } else if (params.actor.role === "hod") {
    const ok = await canAccessDepartment(db, params.actor, dp.department_id);
    if (!ok) throw new DomainError("FORBIDDEN", "Dispute belongs to another department.", 403);
  } else if (params.actor.role === "lecturer") {
    const ok =
      dp.lecturer_id === params.actor.id ||
      (await isLecturerAssignedToOffering(db, dp.offering_id, params.actor.id));
    if (!ok) throw new DomainError("FORBIDDEN", "Dispute belongs to another lecturer's session.", 403);
  } else {
    throw new DomainError("FORBIDDEN", "Insufficient permissions to resolve disputes.", 403);
  }

  if (dp.status !== "submitted") {
    throw new DomainError("INVALID_STATE_TRANSITION", `Dispute is already "${dp.status}".`, 409);
  }

  const nextRecStatus =
    params.decision === "resolved_present"
      ? "present"
      : params.decision === "resolved_late"
        ? "late"
        : "rejected";

  return db.transaction(async (tx) => {
    const upd = await tx.query(
      `UPDATE disputes
          SET status = $2,
              decided_by = $3,
              decided_at = $4,
              decision_note = $5
        WHERE id = $1
        RETURNING *`,
      [dp.id, params.decision, params.actor.id, now.toISOString(), params.decisionNote ?? null],
    );

    await tx.query(
      `UPDATE attendance_records
          SET status = $2,
              reviewed_by = $3,
              reviewed_at = $4,
              review_note = COALESCE($5, review_note)
        WHERE id = $1`,
      [dp.record_id, nextRecStatus, params.actor.id, now.toISOString(), params.decisionNote ?? null],
    );

    await tx.query(
      `INSERT INTO notifications (user_id, channel, type, payload)
       VALUES ($1, 'in_app', 'dispute.resolved', $2::jsonb)`,
      [
        dp.student_id,
        JSON.stringify({
          disputeId: dp.id,
          courseCode: dp.course_code,
          decision: params.decision,
          note: params.decisionNote ?? null,
        }),
      ],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "dispute.resolved",
      entityType: "dispute",
      entityId: dp.id,
      before: { status: dp.status },
      after: {
        status: params.decision,
        record_status: nextRecStatus,
        decision_note: params.decisionNote ?? null,
      },
      ip: params.ip,
    });

    return upd.rows[0]!;
  });
}

/**
 * Student confirms "Lecturer absent" (Section 6.3):
 * Available ONLY when scheduled/missed session is past scheduled_start and NOT opened.
 * Requires login, active registration, and valid proximity signal (not far from campus).
 */
export async function reportLecturerAbsent(
  db: DatabaseClient,
  params: {
    sessionId: string;
    student: AuthenticatedUser;
    ip: string;
    proximity: ClientProximityPayload;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const sessRes = await db.query<{
    id: string;
    offering_id: string;
    state: string;
    scheduled_start: string | Date;
    department_id: string;
    course_code: string;
    venue_id: string;
    venue_name: string;
    venue_lat: number | null;
    venue_lng: number | null;
    venue_tolerance_m: number;
    venue_network_cidrs: string[];
    venue_proximity_policy: VenueProximityTarget["proximityPolicy"] | null;
  }>(
    `SELECT cs.id, cs.offering_id, cs.state, cs.scheduled_start,
            c.department_id, c.code AS course_code,
            v.id AS venue_id, v.name AS venue_name,
            v.lat AS venue_lat, v.lng AS venue_lng,
            v.tolerance_m AS venue_tolerance_m,
            v.network_cidrs AS venue_network_cidrs,
            v.proximity_policy AS venue_proximity_policy
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN venues v ON v.id = cs.venue_id
      WHERE cs.id = $1`,
    [params.sessionId],
  );
  const session = sessRes.rows[0];
  if (!session) throw new DomainError("NOT_FOUND", "Class session not found.", 404);

  if (session.state !== "scheduled" && session.state !== "missed") {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Cannot report lecturer absent when the session is "${session.state}".`,
      409,
    );
  }

  if (now.getTime() < new Date(session.scheduled_start).getTime()) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "You can only report a lecturer absent after the scheduled class start time has passed.",
      400,
    );
  }

  // Must be registered for the course offering
  const regRes = await db.query<{ id: string }>(
    `SELECT id FROM registrations WHERE offering_id = $1 AND student_id = $2 AND status = 'registered'`,
    [session.offering_id, params.student.id],
  );
  if (regRes.rows.length === 0) {
    throw new DomainError(
      "NOT_REGISTERED",
      `Only students registered for ${session.course_code} may submit absence evidence.`,
      403,
    );
  }

  // Must pass a valid proximity check (at venue / campus)
  const cfg = await getRuntimeConfig(db);
  const prox = await runProximityVerification({
    requestIp: params.ip,
    venue: {
      id: session.venue_id,
      name: session.venue_name,
      lat: session.venue_lat,
      lng: session.venue_lng,
      toleranceM: session.venue_tolerance_m ?? cfg.GPS_TOLERANCE_M,
      networkCidrs: session.venue_network_cidrs ?? [],
      proximityPolicy: session.venue_proximity_policy ?? { mode: "standard" },
    },
    client: params.proximity,
    tokenFresh: true, // no QR exists when lecturer hasn't opened
    gpsMaxAcceptedAccuracyM: cfg.GPS_MAX_ACCEPTED_ACCURACY_M,
    campusMaxDistanceM: cfg.CAMPUS_MAX_DISTANCE_M,
  });

  if (prox.confidence === "low" || prox.action === "reject") {
    throw new DomainError(
      "LOW_PROXIMITY",
      "You must be physically at the lecture venue/campus to confirm a lecturer absence.",
      403,
      { distanceToVenueM: prox.distanceToVenueM },
    );
  }

  return db.transaction(async (tx) => {
    const ins = await tx.query<{
      id: string;
      reported_at: string;
      proximity_confidence: string;
    }>(
      `INSERT INTO lecturer_absent_reports (
         class_session_id, student_id, reported_at, proximity_confidence, network_matched, distance_to_venue_m
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (class_session_id, student_id)
       DO UPDATE SET reported_at = EXCLUDED.reported_at, updated_at = NOW()
       RETURNING id, reported_at::text AS reported_at, proximity_confidence`,
      [
        session.id,
        params.student.id,
        now.toISOString(),
        prox.confidence,
        prox.networkMatched,
        prox.distanceToVenueM,
      ],
    );
    const report = ins.rows[0]!;

    const aggRes = await tx.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM lecturer_absent_reports WHERE class_session_id = $1`,
      [session.id],
    );
    const totalConfirmations = Number(aggRes.rows[0]?.total ?? 1);

    await writeAuditLog(tx, {
      actorId: params.student.id,
      action: "session.lecturer_absent_reported",
      entityType: "lecturer_absent_report",
      entityId: report.id,
      after: {
        class_session_id: session.id,
        proximity_confidence: prox.confidence,
        network_matched: prox.networkMatched,
        totalConfirmations,
      },
      ip: params.ip,
    });

    return { report, totalConfirmations };
  });
}

/**
 * Aggregated "Lecturer Absent" evidence for the HOD / Admin / Auditor dashboard (Section 6.3).
 */
export async function getAggregatedLecturerAbsentEvidence(
  db: DatabaseClient,
  actor: AuthenticatedUser,
) {
  const baseQuery = `
    SELECT cs.id AS session_id,
           cs.session_date::text AS session_date,
           cs.scheduled_start::text AS scheduled_start,
           cs.state AS session_state,
           c.code AS course_code, c.title AS course_title,
           d.code AS department_code,
           v.name AS venue_name,
           lec.name AS lecturer_name, lec.matric_or_staff_no AS lecturer_staff_no,
           COUNT(lar.id)::int AS confirmation_count,
           COUNT(lar.id) FILTER (WHERE lar.proximity_confidence = 'high')::int AS high_confidence_count,
           COUNT(lar.id) FILTER (WHERE lar.network_matched = TRUE)::int AS network_matched_count,
           MIN(lar.reported_at)::text AS first_reported_at,
           MAX(lar.reported_at)::text AS last_reported_at
      FROM lecturer_absent_reports lar
      JOIN class_sessions cs ON cs.id = lar.class_session_id
      JOIN course_offerings co ON co.id = cs.offering_id
      JOIN courses c ON c.id = co.course_id
      JOIN departments d ON d.id = c.department_id
      JOIN venues v ON v.id = cs.venue_id
      JOIN users lec ON lec.id = cs.lecturer_id`;

  if (actor.role === "admin" || actor.role === "auditor") {
    const res = await db.query(
      `${baseQuery}
       GROUP BY cs.id, c.code, c.title, d.code, v.name, lec.name, lec.matric_or_staff_no
       ORDER BY confirmation_count DESC, last_reported_at DESC
       LIMIT 100`,
    );
    return res.rows;
  }

  if (actor.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, actor.id);
    if (deptIds.length === 0) return [];
    const res = await db.query(
      `${baseQuery}
       WHERE c.department_id = ANY($1::uuid[])
       GROUP BY cs.id, c.code, c.title, d.code, v.name, lec.name, lec.matric_or_staff_no
       ORDER BY confirmation_count DESC, last_reported_at DESC
       LIMIT 100`,
      [deptIds],
    );
    return res.rows;
  }

  throw new DomainError("FORBIDDEN", "Only HODs, Admins, or Auditors can view absence evidence.", 403);
}
