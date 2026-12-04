import crypto from "crypto";
import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import type { ApiErrorCode } from "@/lib/api/errors";
import { canAccessDepartment } from "@/lib/auth/rbac";
import { getRuntimeConfig } from "@/lib/config/service";
import { getInstitutionBranding } from "@/lib/env";
import { writeAuditLog } from "@/lib/audit/logger";
import {
  canTransitionReschedule,
  canTransitionSession,
  evaluateOpenWindow,
  findRestrictedWindowViolation,
  institutionLocalToUtc,
  toInstitutionWallClock,
  type CancellationReasonCode,
  type ClassSessionState,
  type RescheduleStatus,
} from "@/lib/sessions/state-machine";

export class DomainError extends Error {
  public readonly code: ApiErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    message: string,
    status: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function generateSessionSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

export const PUBLIC_SESSION_COLUMNS = `
  cs.id, cs.slot_id, cs.offering_id, cs.venue_id, cs.lecturer_id,
  cs.session_date::text AS session_date,
  cs.scheduled_start, cs.scheduled_end, cs.state,
  cs.opened_at, cs.closed_at, cs.opened_by,
  cs.authorised, cs.unauthorised_reason, cs.note,
  cs.rescheduled_from_session_id,
  c.code AS course_code, c.title AS course_title, c.department_id,
  co.section,
  v.name AS venue_name, v.building AS venue_building,
  u.name AS lecturer_name, u.matric_or_staff_no AS lecturer_staff_no
`;

interface SessionCoreRow {
  id: string;
  slot_id: string | null;
  offering_id: string;
  venue_id: string;
  lecturer_id: string;
  session_date: string;
  scheduled_start: string | Date;
  scheduled_end: string | Date;
  state: ClassSessionState;
  opened_at: string | Date | null;
  closed_at: string | Date | null;
  opened_by: string | null;
  authorised: boolean;
  unauthorised_reason: string | null;
  note: string | null;
  department_id: string;
  course_code: string;
  course_title: string;
}

async function loadSessionCore(
  db: DatabaseClient,
  sessionId: string,
): Promise<SessionCoreRow | null> {
  const res = await db.query<SessionCoreRow>(
    `SELECT cs.id, cs.slot_id, cs.offering_id, cs.venue_id, cs.lecturer_id,
            cs.session_date::text AS session_date,
            cs.scheduled_start, cs.scheduled_end, cs.state,
            cs.opened_at, cs.closed_at, cs.opened_by,
            cs.authorised, cs.unauthorised_reason, cs.note,
            c.department_id, c.code AS course_code, c.title AS course_title
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE cs.id = $1`,
    [sessionId],
  );
  return res.rows[0] ?? null;
}

export async function isLecturerAssignedToOffering(
  db: DatabaseClient,
  offeringId: string,
  userId: string,
): Promise<boolean> {
  const res = await db.query<{ ok: number }>(
    `SELECT 1 AS ok FROM offering_lecturers WHERE offering_id = $1 AND lecturer_id = $2
     UNION
     SELECT 1 AS ok FROM timetable_slots WHERE offering_id = $1 AND lecturer_id = $2
     LIMIT 1`,
    [offeringId, userId],
  );
  return res.rows.length > 0;
}

async function isLecturerForSession(
  db: DatabaseClient,
  session: SessionCoreRow,
  user: AuthenticatedUser,
): Promise<boolean> {
  if (user.role === "admin") return true;
  if (user.role !== "lecturer" && user.role !== "hod") return false;
  if (session.lecturer_id === user.id) return true;
  return isLecturerAssignedToOffering(db, session.offering_id, user.id);
}

async function notifyDepartmentHods(
  tx: DatabaseClient,
  departmentId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<number> {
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
  return hods.rows.length;
}

async function notifyRegisteredStudents(
  tx: DatabaseClient,
  offeringId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<number> {
  const students = await tx.query<{ student_id: string }>(
    `SELECT student_id FROM registrations WHERE offering_id = $1 AND status = 'registered'`,
    [offeringId],
  );
  for (const st of students.rows) {
    await tx.query(
      `INSERT INTO notifications (user_id, channel, type, payload)
       VALUES ($1, 'in_app', $2, $3::jsonb)`,
      [st.student_id, type, JSON.stringify(payload)],
    );
  }
  return students.rows.length;
}

/**
 * Generate class_sessions from recurring timetable_slots across [fromDate, toDate] (inclusive).
 * Idempotent: unique index on (slot_id, session_date) prevents duplicates.
 */
export async function generateSessionsForDateRange(
  db: DatabaseClient,
  params: {
    fromDate: string; // YYYY-MM-DD
    toDate: string; // YYYY-MM-DD
    actorId?: string | null;
    ip?: string | null;
  },
): Promise<{ createdCount: number; skippedCount: number }> {
  const timezone = getInstitutionBranding().timezone;
  const startDay = new Date(`${params.fromDate}T00:00:00Z`);
  const endDay = new Date(`${params.toDate}T00:00:00Z`);
  if (Number.isNaN(startDay.getTime()) || Number.isNaN(endDay.getTime()) || endDay < startDay) {
    throw new DomainError("VALIDATION_ERROR", "Invalid date range for session generation.", 400);
  }

  const diffDays = Math.round((endDay.getTime() - startDay.getTime()) / 86_400_000);
  if (diffDays > 180) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Date range cannot exceed 180 days per generation call.",
      400,
    );
  }

  const slotsRes = await db.query<{
    id: string;
    offering_id: string;
    venue_id: string;
    lecturer_id: string;
    weekday: number;
    start_time: string;
    end_time: string;
    valid_from: string;
    valid_to: string;
  }>(
    `SELECT id, offering_id, venue_id, lecturer_id, weekday,
            start_time::text AS start_time, end_time::text AS end_time,
            valid_from::text AS valid_from, valid_to::text AS valid_to
       FROM timetable_slots
      WHERE valid_from <= $2::date AND valid_to >= $1::date`,
    [params.fromDate, params.toDate],
  );

  let createdCount = 0;
  let skippedCount = 0;

  await db.transaction(async (tx) => {
    for (let offset = 0; offset <= diffDays; offset++) {
      const current = new Date(startDay.getTime() + offset * 86_400_000);
      const dateStr = current.toISOString().slice(0, 10);
      const weekday = current.getUTCDay(); // YYYY-MM-DD UTC day-of-week matches local calendar day-of-week

      for (const slot of slotsRes.rows) {
        if (slot.weekday !== weekday) continue;
        if (dateStr < slot.valid_from || dateStr > slot.valid_to) continue;

        const scheduledStart = institutionLocalToUtc(dateStr, slot.start_time, timezone);
        const scheduledEnd = institutionLocalToUtc(dateStr, slot.end_time, timezone);
        const secret = generateSessionSecret();

        const ins = await tx.query<{ id: string }>(
          `INSERT INTO class_sessions (
             slot_id, offering_id, venue_id, lecturer_id, session_date,
             scheduled_start, scheduled_end, state, authorised, session_secret
           )
           VALUES ($1, $2, $3, $4, $5::date, $6, $7, 'scheduled', TRUE, $8)
           ON CONFLICT (slot_id, session_date) WHERE slot_id IS NOT NULL DO NOTHING
           RETURNING id`,
          [
            slot.id,
            slot.offering_id,
            slot.venue_id,
            slot.lecturer_id,
            dateStr,
            scheduledStart.toISOString(),
            scheduledEnd.toISOString(),
            secret,
          ],
        );

        if (ins.rows.length > 0) {
          createdCount++;
        } else {
          skippedCount++;
        }
      }
    }

    await writeAuditLog(tx, {
      actorId: params.actorId ?? null,
      action: "sessions.generate",
      entityType: "class_session_batch",
      entityId: `${params.fromDate}..${params.toDate}`,
      after: { createdCount, skippedCount },
      ip: params.ip ?? null,
    });
  });

  return { createdCount, skippedCount };
}

/**
 * Lecturer (or team-teaching co-lecturer) opens a scheduled session.
 * Enforces open window rules; if forced outside window, opens with authorised=false and notifies HOD.
 */
export async function openClassSession(
  db: DatabaseClient,
  params: {
    sessionId: string;
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
    forceUnauthorised?: boolean;
  },
) {
  const now = params.now ?? new Date();
  const session = await loadSessionCore(db, params.sessionId);
  if (!session) {
    throw new DomainError("NOT_FOUND", "Class session not found.", 404);
  }

  const permitted = await isLecturerForSession(db, session, params.actor);
  if (!permitted) {
    throw new DomainError(
      "FORBIDDEN",
      "You can only open sessions for courses assigned to you.",
      403,
    );
  }

  if (!canTransitionSession(session.state, "open")) {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Cannot open a session currently in "${session.state}" state.`,
      409,
    );
  }

  const cfg = await getRuntimeConfig(db);
  const timezone = getInstitutionBranding().timezone;
  const windowCheck = evaluateOpenWindow({
    scheduledStart: new Date(session.scheduled_start),
    now,
    openWindowBeforeMin: cfg.OPEN_WINDOW_BEFORE_MIN,
    openWindowAfterMin: cfg.OPEN_WINDOW_AFTER_MIN,
  });

  const restrictedHit = findRestrictedWindowViolation({
    startUtc: now,
    endUtc: new Date(now.getTime() + 60 * 60_000),
    restrictedWindows: cfg.RESTRICTED_TEACHING_WINDOWS,
    timezone,
  });

  const isUnauthorised = !windowCheck.withinWindow || restrictedHit !== null;

  if (isUnauthorised && !params.forceUnauthorised) {
    const reason = restrictedHit
      ? `Cannot open during restricted window (${restrictedHit.label}).`
      : windowCheck.status === "too_early"
        ? `Session opens at most ${cfg.OPEN_WINDOW_BEFORE_MIN} minutes before scheduled start.`
        : `Open window closed ${cfg.OPEN_WINDOW_AFTER_MIN} minutes after scheduled start.`;
    throw new DomainError("OUTSIDE_OPEN_WINDOW", reason, 400, {
      windowStatus: windowCheck.status,
      windowOpensAt: windowCheck.windowOpensAt.toISOString(),
      windowClosesAt: windowCheck.windowClosesAt.toISOString(),
      restrictedWindow: restrictedHit?.label ?? null,
    });
  }

  const unauthorisedReason = isUnauthorised
    ? restrictedHit
      ? `restricted_window:${restrictedHit.label}`
      : `outside_open_window:${windowCheck.status}`
    : null;

  const updated = await db.transaction(async (tx) => {
    const res = await tx.query(
      `UPDATE class_sessions
          SET state = 'open',
              opened_at = $2,
              opened_by = $3,
              authorised = $4,
              unauthorised_reason = $5
        WHERE id = $1 AND state = 'scheduled'
        RETURNING id, slot_id, offering_id, venue_id, lecturer_id,
                  session_date::text AS session_date, scheduled_start, scheduled_end,
                  state, opened_at, closed_at, opened_by, authorised, unauthorised_reason, note`,
      [session.id, now.toISOString(), params.actor.id, !isUnauthorised, unauthorisedReason],
    );
    const row = res.rows[0];
    if (!row) {
      throw new DomainError(
        "INVALID_STATE_TRANSITION",
        "Session was already opened or changed by another lecturer.",
        409,
      );
    }

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: isUnauthorised ? "session.open_unauthorised" : "session.open",
      entityType: "class_session",
      entityId: session.id,
      before: { state: session.state, authorised: session.authorised },
      after: {
        state: "open",
        opened_at: now.toISOString(),
        authorised: !isUnauthorised,
        unauthorised_reason: unauthorisedReason,
      },
      ip: params.ip,
    });

    if (isUnauthorised) {
      await notifyDepartmentHods(tx, session.department_id, "session.unauthorised_opened", {
        sessionId: session.id,
        courseCode: session.course_code,
        lecturerName: params.actor.name,
        reason: unauthorisedReason,
        openedAt: now.toISOString(),
      });
    }

    return row;
  });

  return updated;
}

/**
 * Section 6.4: An ad-hoc session held at an unscheduled/unapproved time is permitted
 * to record attendance, but is marked authorised = false and immediately notifies the HOD.
 */
export async function openAdhocUnauthorisedSession(
  db: DatabaseClient,
  params: {
    offeringId: string;
    venueId: string;
    durationMinutes: number;
    note?: string;
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  if (params.actor.role !== "admin") {
    const assigned = await isLecturerAssignedToOffering(db, params.offeringId, params.actor.id);
    if (!assigned) {
      throw new DomainError("FORBIDDEN", "You are not assigned to this course offering.", 403);
    }
  }

  const offRes = await db.query<{ department_id: string; code: string }>(
    `SELECT c.department_id, c.code
       FROM course_offerings co
       JOIN courses c ON c.id = co.course_id
      WHERE co.id = $1`,
    [params.offeringId],
  );
  const off = offRes.rows[0];
  if (!off) throw new DomainError("NOT_FOUND", "Course offering not found.", 404);

  const timezone = getInstitutionBranding().timezone;
  const wall = toInstitutionWallClock(now, timezone);
  const scheduledEnd = new Date(now.getTime() + params.durationMinutes * 60_000);

  return db.transaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `INSERT INTO class_sessions (
         slot_id, offering_id, venue_id, lecturer_id, session_date,
         scheduled_start, scheduled_end, state, opened_at, opened_by,
         authorised, unauthorised_reason, session_secret, note
       )
       VALUES (NULL, $1, $2, $3, $4::date, $5, $6, 'open', $5, $3, FALSE, 'unscheduled_adhoc_session', $7, $8)
       RETURNING id, slot_id, offering_id, venue_id, lecturer_id,
                 session_date::text AS session_date, scheduled_start, scheduled_end,
                 state, opened_at, closed_at, opened_by, authorised, unauthorised_reason, note`,
      [
        params.offeringId,
        params.venueId,
        params.actor.id,
        wall.dateStr,
        now.toISOString(),
        scheduledEnd.toISOString(),
        generateSessionSecret(),
        params.note ?? null,
      ],
    );
    const created = res.rows[0]!;

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "session.open_unauthorised",
      entityType: "class_session",
      entityId: created.id,
      after: {
        offering_id: params.offeringId,
        venue_id: params.venueId,
        state: "open",
        authorised: false,
        unauthorised_reason: "unscheduled_adhoc_session",
      },
      ip: params.ip,
    });

    await notifyDepartmentHods(tx, off.department_id, "session.unauthorised_opened", {
      sessionId: created.id,
      courseCode: off.code,
      lecturerName: params.actor.name,
      reason: "unscheduled_adhoc_session",
      openedAt: now.toISOString(),
    });

    return created;
  });
}

/**
 * Close an open session manually (optionally recording a lecture topic note).
 */
export async function closeClassSession(
  db: DatabaseClient,
  params: {
    sessionId: string;
    actor: AuthenticatedUser;
    ip: string;
    note?: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const session = await loadSessionCore(db, params.sessionId);
  if (!session) throw new DomainError("NOT_FOUND", "Class session not found.", 404);

  const permitted = await isLecturerForSession(db, session, params.actor);
  if (!permitted) {
    throw new DomainError("FORBIDDEN", "You can only close your own sessions.", 403);
  }

  if (!canTransitionSession(session.state, "closed")) {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Cannot close a session currently in "${session.state}" state.`,
      409,
    );
  }

  return db.transaction(async (tx) => {
    const res = await tx.query(
      `UPDATE class_sessions
          SET state = 'closed',
              closed_at = $2,
              note = COALESCE($3, note)
        WHERE id = $1 AND state = 'open'
        RETURNING id, slot_id, offering_id, venue_id, lecturer_id,
                  session_date::text AS session_date, scheduled_start, scheduled_end,
                  state, opened_at, closed_at, opened_by, authorised, unauthorised_reason, note`,
      [session.id, now.toISOString(), params.note ?? null],
    );
    const updated = res.rows[0]!;

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "session.close",
      entityType: "class_session",
      entityId: session.id,
      before: { state: session.state, note: session.note },
      after: { state: "closed", closed_at: now.toISOString(), note: params.note ?? session.note },
      ip: params.ip,
    });

    return updated;
  });
}

/**
 * Cancel a scheduled session with a mandatory reason code (excluded from attendance denominator).
 */
export async function cancelClassSession(
  db: DatabaseClient,
  params: {
    sessionId: string;
    reasonCode: CancellationReasonCode;
    note?: string;
    actor: AuthenticatedUser;
    ip: string;
  },
) {
  const session = await loadSessionCore(db, params.sessionId);
  if (!session) throw new DomainError("NOT_FOUND", "Class session not found.", 404);

  const isLec = await isLecturerForSession(db, session, params.actor);
  const isHod =
    params.actor.role === "hod" &&
    (await canAccessDepartment(db, params.actor, session.department_id));

  if (!isLec && !isHod && params.actor.role !== "admin") {
    throw new DomainError("FORBIDDEN", "You do not have permission to cancel this session.", 403);
  }

  if (!canTransitionSession(session.state, "cancelled")) {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Cannot cancel a session currently in "${session.state}" state.`,
      409,
    );
  }

  return db.transaction(async (tx) => {
    const updatedRes = await tx.query(
      `UPDATE class_sessions
          SET state = 'cancelled'
        WHERE id = $1 AND state = 'scheduled'
        RETURNING id, offering_id, state, scheduled_start, scheduled_end`,
      [session.id],
    );

    const cancelRes = await tx.query(
      `INSERT INTO cancellations (class_session_id, reason_code, note, decided_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, class_session_id, reason_code, note, decided_by, created_at`,
      [session.id, params.reasonCode, params.note ?? null, params.actor.id],
    );

    const notifiedStudents = await notifyRegisteredStudents(
      tx,
      session.offering_id,
      "session.cancelled",
      {
        sessionId: session.id,
        courseCode: session.course_code,
        scheduledStart: session.scheduled_start,
        reasonCode: params.reasonCode,
        note: params.note ?? null,
      },
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "session.cancel",
      entityType: "class_session",
      entityId: session.id,
      before: { state: session.state },
      after: {
        state: "cancelled",
        reason_code: params.reasonCode,
        note: params.note ?? null,
        notifiedStudents,
      },
      ip: params.ip,
    });

    return {
      session: updatedRes.rows[0]!,
      cancellation: cancelRes.rows[0]!,
      notifiedStudents,
    };
  });
}

async function checkVenueAndStudentClashes(
  db: DatabaseClient,
  params: {
    offeringId: string;
    excludeSessionId: string;
    newVenueId: string;
    newStart: Date;
    newEnd: Date;
  },
): Promise<void> {
  // 1. Venue free check
  const venueClash = await db.query<{ id: string; course_code: string }>(
    `SELECT cs.id, c.code AS course_code
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE cs.venue_id = $1
        AND cs.id <> $2
        AND cs.state IN ('scheduled', 'open')
        AND cs.scheduled_start < $4
        AND cs.scheduled_end > $3
      LIMIT 1`,
    [
      params.newVenueId,
      params.excludeSessionId,
      params.newStart.toISOString(),
      params.newEnd.toISOString(),
    ],
  );
  if (venueClash.rows[0]) {
    throw new DomainError(
      "VENUE_CONFLICT",
      `Selected venue is already booked by ${venueClash.rows[0].course_code} during that time.`,
      409,
      { clashingSessionId: venueClash.rows[0].id, clashingCourse: venueClash.rows[0].course_code },
    );
  }

  // 2. Detectable student clash check across registered students
  const studentClash = await db.query<{
    clashing_course: string;
    student_count: number;
  }>(
    `SELECT c2.code AS clashing_course, COUNT(DISTINCT r1.student_id)::int AS student_count
       FROM registrations r1
       JOIN registrations r2
         ON r2.student_id = r1.student_id
        AND r2.status = 'registered'
        AND r2.offering_id <> r1.offering_id
       JOIN class_sessions cs2
         ON cs2.offering_id = r2.offering_id
        AND cs2.id <> $2
        AND cs2.state IN ('scheduled', 'open')
        AND cs2.scheduled_start < $4
        AND cs2.scheduled_end > $3
       JOIN course_offerings co2 ON co2.id = cs2.offering_id
       JOIN courses c2 ON c2.id = co2.course_id
      WHERE r1.offering_id = $1 AND r1.status = 'registered'
      GROUP BY c2.code
      ORDER BY student_count DESC
      LIMIT 1`,
    [
      params.offeringId,
      params.excludeSessionId,
      params.newStart.toISOString(),
      params.newEnd.toISOString(),
    ],
  );
  if (studentClash.rows[0] && studentClash.rows[0].student_count > 0) {
    throw new DomainError(
      "STUDENT_CLASH",
      `${studentClash.rows[0].student_count} registered student(s) have a clash with ${studentClash.rows[0].clashing_course} at that time.`,
      409,
      {
        clashingCourse: studentClash.rows[0].clashing_course,
        clashingStudentCount: studentClash.rows[0].student_count,
      },
    );
  }
}

/**
 * Lecturer submits a reschedule request. Enforces restricted teaching windows,
 * venue availability, and detectable student clashes before queuing for HOD approval.
 */
export async function submitRescheduleRequest(
  db: DatabaseClient,
  params: {
    classSessionId: string;
    newStart: Date;
    newEnd: Date;
    newVenueId: string;
    reason: string;
    actor: AuthenticatedUser;
    ip: string;
  },
) {
  if (params.newEnd <= params.newStart) {
    throw new DomainError("VALIDATION_ERROR", "new_end must be after new_start.", 400);
  }

  const session = await loadSessionCore(db, params.classSessionId);
  if (!session) throw new DomainError("NOT_FOUND", "Class session not found.", 404);

  const permitted = await isLecturerForSession(db, session, params.actor);
  if (!permitted) {
    throw new DomainError("FORBIDDEN", "You can only reschedule your own sessions.", 403);
  }

  if (session.state !== "scheduled") {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Only scheduled sessions can be rescheduled (current state: "${session.state}").`,
      409,
    );
  }

  const cfg = await getRuntimeConfig(db);
  const timezone = getInstitutionBranding().timezone;

  const restrictedHit = findRestrictedWindowViolation({
    startUtc: params.newStart,
    endUtc: params.newEnd,
    restrictedWindows: cfg.RESTRICTED_TEACHING_WINDOWS,
    timezone,
  });
  if (restrictedHit) {
    throw new DomainError(
      "RESTRICTED_WINDOW",
      `Proposed time falls inside a restricted window: ${restrictedHit.label} (${restrictedHit.start}–${restrictedHit.end}).`,
      400,
      { window: restrictedHit },
    );
  }

  await checkVenueAndStudentClashes(db, {
    offeringId: session.offering_id,
    excludeSessionId: session.id,
    newVenueId: params.newVenueId,
    newStart: params.newStart,
    newEnd: params.newEnd,
  });

  return db.transaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `INSERT INTO reschedule_requests (
         class_session_id, slot_id, offering_id, new_start, new_end, new_venue_id, reason, status, requested_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'submitted', $8)
       RETURNING id, class_session_id, slot_id, offering_id, new_start, new_end, new_venue_id, reason, status, requested_by, created_at`,
      [
        session.id,
        session.slot_id,
        session.offering_id,
        params.newStart.toISOString(),
        params.newEnd.toISOString(),
        params.newVenueId,
        params.reason,
        params.actor.id,
      ],
    );
    const created = res.rows[0]!;

    await notifyDepartmentHods(tx, session.department_id, "reschedule.submitted", {
      requestId: created.id,
      sessionId: session.id,
      courseCode: session.course_code,
      requestedBy: params.actor.name,
      newStart: params.newStart.toISOString(),
      reason: params.reason,
    });

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "reschedule.submit",
      entityType: "reschedule_request",
      entityId: created.id,
      after: {
        class_session_id: session.id,
        new_start: params.newStart.toISOString(),
        new_end: params.newEnd.toISOString(),
        new_venue_id: params.newVenueId,
        reason: params.reason,
        status: "submitted",
      },
      ip: params.ip,
    });

    return created;
  });
}

/**
 * HOD (for their department) or Admin approves/rejects a reschedule request.
 * Approved requests mark the original session 'rescheduled', spawn the new approved session,
 * and notify all registered students automatically.
 */
export async function decideRescheduleRequest(
  db: DatabaseClient,
  params: {
    requestId: string;
    decision: "approved" | "rejected";
    decisionNote?: string;
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();

  const reqRes = await db.query<{
    id: string;
    class_session_id: string | null;
    slot_id: string | null;
    offering_id: string;
    new_start: string | Date;
    new_end: string | Date;
    new_venue_id: string;
    reason: string;
    status: RescheduleStatus;
    requested_by: string;
    department_id: string;
    course_code: string;
  }>(
    `SELECT rr.id, rr.class_session_id, rr.slot_id, rr.offering_id,
            rr.new_start, rr.new_end, rr.new_venue_id, rr.reason, rr.status, rr.requested_by,
            c.department_id, c.code AS course_code
       FROM reschedule_requests rr
       JOIN course_offerings co ON co.id = rr.offering_id
       JOIN courses c ON c.id = co.course_id
      WHERE rr.id = $1`,
    [params.requestId],
  );
  const request = reqRes.rows[0];
  if (!request) {
    throw new DomainError("NOT_FOUND", "Reschedule request not found.", 404);
  }

  const allowed =
    params.actor.role === "admin" ||
    (params.actor.role === "hod" &&
      (await canAccessDepartment(db, params.actor, request.department_id)));

  if (!allowed) {
    throw new DomainError(
      "FORBIDDEN",
      "Only the department HOD or Admin can decide this reschedule request.",
      403,
    );
  }

  if (!canTransitionReschedule(request.status, params.decision)) {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Reschedule request is already "${request.status}".`,
      409,
    );
  }

  if (params.decision === "rejected") {
    return db.transaction(async (tx) => {
      const updated = await tx.query(
        `UPDATE reschedule_requests
            SET status = 'rejected',
                decided_by = $2,
                decided_at = $3,
                decision_note = $4
          WHERE id = $1
          RETURNING *`,
        [request.id, params.actor.id, now.toISOString(), params.decisionNote ?? null],
      );

      await tx.query(
        `INSERT INTO notifications (user_id, channel, type, payload)
         VALUES ($1, 'in_app', 'reschedule.rejected', $2::jsonb)`,
        [
          request.requested_by,
          JSON.stringify({
            requestId: request.id,
            courseCode: request.course_code,
            decisionNote: params.decisionNote ?? null,
          }),
        ],
      );

      await writeAuditLog(tx, {
        actorId: params.actor.id,
        action: "reschedule.reject",
        entityType: "reschedule_request",
        entityId: request.id,
        before: { status: request.status },
        after: { status: "rejected", decision_note: params.decisionNote ?? null },
        ip: params.ip,
      });

      return { request: updated.rows[0]!, spawnedSession: null, notifiedStudents: 0 };
    });
  }

  // Approval path: re-validate constraints & spawn new approved session
  const newStart = new Date(request.new_start);
  const newEnd = new Date(request.new_end);
  const cfg = await getRuntimeConfig(db);
  const timezone = getInstitutionBranding().timezone;

  const restrictedHit = findRestrictedWindowViolation({
    startUtc: newStart,
    endUtc: newEnd,
    restrictedWindows: cfg.RESTRICTED_TEACHING_WINDOWS,
    timezone,
  });
  if (restrictedHit) {
    throw new DomainError(
      "RESTRICTED_WINDOW",
      `Cannot approve: proposed time falls in restricted window (${restrictedHit.label}).`,
      400,
    );
  }

  if (!request.class_session_id) {
    throw new DomainError("VALIDATION_ERROR", "Reschedule request has no class_session_id.", 400);
  }

  const original = await loadSessionCore(db, request.class_session_id);
  if (!original || !canTransitionSession(original.state, "rescheduled")) {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Original session cannot be rescheduled from state "${original?.state ?? "missing"}".`,
      409,
    );
  }

  await checkVenueAndStudentClashes(db, {
    offeringId: request.offering_id,
    excludeSessionId: original.id,
    newVenueId: request.new_venue_id,
    newStart,
    newEnd,
  });

  const wall = toInstitutionWallClock(newStart, timezone);

  return db.transaction(async (tx) => {
    // 1. Mark original session as rescheduled
    await tx.query(
      `UPDATE class_sessions SET state = 'rescheduled' WHERE id = $1`,
      [original.id],
    );

    // 2. Spawn new approved scheduled session
    const spawnedRes = await tx.query<{ id: string }>(
      `INSERT INTO class_sessions (
         slot_id, offering_id, venue_id, lecturer_id, session_date,
         scheduled_start, scheduled_end, state, authorised, session_secret,
         rescheduled_from_session_id
       )
       VALUES (NULL, $1, $2, $3, $4::date, $5, $6, 'scheduled', TRUE, $7, $8)
       RETURNING id, offering_id, venue_id, lecturer_id, session_date::text AS session_date,
                 scheduled_start, scheduled_end, state, authorised, rescheduled_from_session_id`,
      [
        original.offering_id,
        request.new_venue_id,
        original.lecturer_id,
        wall.dateStr,
        newStart.toISOString(),
        newEnd.toISOString(),
        generateSessionSecret(),
        original.id,
      ],
    );
    const spawned = spawnedRes.rows[0]!;

    // 3. Mark reschedule request approved
    const updatedReqRes = await tx.query(
      `UPDATE reschedule_requests
          SET status = 'approved',
              decided_by = $2,
              decided_at = $3,
              decision_note = $4,
              spawned_session_id = $5
        WHERE id = $1
        RETURNING *`,
      [request.id, params.actor.id, now.toISOString(), params.decisionNote ?? null, spawned.id],
    );

    // 4. Notify all registered students + lecturer
    const notifiedStudents = await notifyRegisteredStudents(
      tx,
      original.offering_id,
      "session.rescheduled",
      {
        oldSessionId: original.id,
        newSessionId: spawned.id,
        courseCode: request.course_code,
        newStart: newStart.toISOString(),
        newEnd: newEnd.toISOString(),
        newVenueId: request.new_venue_id,
      },
    );

    await tx.query(
      `INSERT INTO notifications (user_id, channel, type, payload)
       VALUES ($1, 'in_app', 'reschedule.approved', $2::jsonb)`,
      [
        request.requested_by,
        JSON.stringify({
          requestId: request.id,
          newSessionId: spawned.id,
          courseCode: request.course_code,
        }),
      ],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "reschedule.approve",
      entityType: "reschedule_request",
      entityId: request.id,
      before: { status: request.status, original_session_state: original.state },
      after: {
        status: "approved",
        spawned_session_id: spawned.id,
        notifiedStudents,
        decision_note: params.decisionNote ?? null,
      },
      ip: params.ip,
    });

    return {
      request: updatedReqRes.rows[0]!,
      spawnedSession: spawned,
      notifiedStudents,
    };
  });
}

/**
 * Scheduled lifecycle job (Section 6.1, 6.3, 18):
 * 1. Marks scheduled sessions past (scheduled_start + OPEN_WINDOW_AFTER_MIN) as 'missed' and notifies HOD.
 * 2. Auto-closes open sessions past (scheduled_end + AUTO_CLOSE_GRACE_MIN).
 */
export async function runSessionSweep(
  db: DatabaseClient,
  params?: { now?: Date; actorId?: string | null; ip?: string | null },
): Promise<{
  markedMissedCount: number;
  autoClosedCount: number;
  missedSessionIds: string[];
  autoClosedSessionIds: string[];
}> {
  const now = params?.now ?? new Date();
  const cfg = await getRuntimeConfig(db);

  const missedCutoff = new Date(now.getTime() - cfg.OPEN_WINDOW_AFTER_MIN * 60_000);
  const autoCloseCutoff = new Date(now.getTime() - cfg.AUTO_CLOSE_GRACE_MIN * 60_000);

  const missedSessionIds: string[] = [];
  const autoClosedSessionIds: string[] = [];

  await db.transaction(async (tx) => {
    // 1. Detect missed sessions
    const dueMissed = await tx.query<{
      id: string;
      offering_id: string;
      lecturer_id: string;
      scheduled_start: string;
      department_id: string;
      course_code: string;
      lecturer_name: string;
    }>(
      `SELECT cs.id, cs.offering_id, cs.lecturer_id, cs.scheduled_start::text AS scheduled_start,
              c.department_id, c.code AS course_code, u.name AS lecturer_name
         FROM class_sessions cs
         JOIN course_offerings co ON co.id = cs.offering_id
         JOIN courses c ON c.id = co.course_id
         JOIN users u ON u.id = cs.lecturer_id
        WHERE cs.state = 'scheduled'
          AND cs.scheduled_start < $1`,
      [missedCutoff.toISOString()],
    );

    for (const s of dueMissed.rows) {
      await tx.query(`UPDATE class_sessions SET state = 'missed' WHERE id = $1`, [s.id]);
      missedSessionIds.push(s.id);

      await notifyDepartmentHods(tx, s.department_id, "session.missed", {
        sessionId: s.id,
        courseCode: s.course_code,
        lecturerName: s.lecturer_name,
        scheduledStart: s.scheduled_start,
        detectedAt: now.toISOString(),
      });

      await writeAuditLog(tx, {
        actorId: params?.actorId ?? null,
        action: "session.missed",
        entityType: "class_session",
        entityId: s.id,
        before: { state: "scheduled" },
        after: { state: "missed", detected_at: now.toISOString() },
        ip: params?.ip ?? null,
      });
    }

    // 2. Auto-close open sessions past end + grace period
    const dueClose = await tx.query<{ id: string }>(
      `SELECT id FROM class_sessions
        WHERE state = 'open'
          AND scheduled_end <= $1`,
      [autoCloseCutoff.toISOString()],
    );

    for (const s of dueClose.rows) {
      await tx.query(
        `UPDATE class_sessions SET state = 'closed', closed_at = $2 WHERE id = $1`,
        [s.id, now.toISOString()],
      );
      autoClosedSessionIds.push(s.id);

      await writeAuditLog(tx, {
        actorId: params?.actorId ?? null,
        action: "session.auto_close",
        entityType: "class_session",
        entityId: s.id,
        before: { state: "open" },
        after: { state: "closed", closed_at: now.toISOString() },
        ip: params?.ip ?? null,
      });
    }
  });

  return {
    markedMissedCount: missedSessionIds.length,
    autoClosedCount: autoClosedSessionIds.length,
    missedSessionIds,
    autoClosedSessionIds,
  };
}
