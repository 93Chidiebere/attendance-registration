import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { getRuntimeConfig } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import { DomainError, isLecturerAssignedToOffering } from "@/lib/sessions/service";
import { canAccessDepartment } from "@/lib/auth/rbac";
import { extractSessionIdFromQrToken, verifyQrToken } from "@/lib/qr/tokens";
import {
  evaluateAttendanceTiming,
  hashDeviceId,
  type AttendanceStatus,
} from "@/lib/attendance/rules";
import { runProximityVerification } from "@/lib/proximity/policy";
import type { ClientProximityPayload, VenueProximityTarget } from "@/lib/proximity/types";
import {
  issueLivenessChallenge,
  verifyStudentFaceAtScan,
} from "@/lib/face/service";
import type { FaceCaptureFrame, FaceVerifier, LivenessPrompt } from "@/lib/face/types";

export interface AttendanceRecordSummary {
  id: string;
  class_session_id: string;
  student_id: string;
  status: AttendanceStatus;
  checked_in_at: string;
  proximity_confidence: string;
  verification_method: string;
  face_score?: number | null;
  liveness_passed?: boolean | null;
  flags: string[];
}

export const UNREGISTERED_ATTENDEE_FLAG = "unregistered_attendee";

/**
 * Strip internal staff-only flags from student-facing API responses so unregistered
 * attendees are silently recorded in PostgreSQL without alerting the student.
 */
function sanitizeRecordForStudent(record: AttendanceRecordSummary): AttendanceRecordSummary {
  return {
    ...record,
    flags: record.flags.filter((f) => f !== UNREGISTERED_ATTENDEE_FLAG),
  };
}

export interface ValidateScanResult {
  alreadyMarked: boolean;
  ticketId: string | null;
  expiresAt: string | null;
  ttlSeconds: number | null;
  proximityEnforcementEnabled: boolean;
  faceVerificationEnabled: boolean;
  faceStatus: "active" | "opted_out" | "not_enrolled" | "pending_admin_review" | "revoked";
  livenessChallenge: {
    challengeId: string;
    prompt: LivenessPrompt;
    instruction: string;
    expiresAt: string;
  } | null;
  session: {
    id: string;
    offeringId: string;
    courseCode: string;
    courseTitle: string;
    section: string;
    venueName: string;
    openedAt: string | null;
  };
  existingRecord: AttendanceRecordSummary | null;
}

export interface SubmitScanResult {
  idempotent: boolean;
  record: AttendanceRecordSummary;
  session: {
    id: string;
    courseCode: string;
    courseTitle: string;
    venueName: string;
  };
  message: string;
}

/**
 * Step 1 of student scan flow (Section 6.2 & 8):
 * Validate rotating QR token, check session open & scan window, verify student registration,
 * return existing record idempotently if already marked, or mint a single-use bound attempt_ticket.
 */
export async function validateScanToken(
  db: DatabaseClient,
  params: {
    token: string;
    student: AuthenticatedUser;
    rawDeviceId: string;
    ip: string;
    now?: Date;
  },
): Promise<ValidateScanResult> {
  const now = params.now ?? new Date();
  const sessionId = extractSessionIdFromQrToken(params.token);
  if (!sessionId) {
    throw new DomainError(
      "TOKEN_INVALID",
      "Invalid QR code. Please scan the live attendance QR displayed in class.",
      400,
    );
  }

  const sessRes = await db.query<{
    id: string;
    offering_id: string;
    state: string;
    opened_at: string | Date | null;
    scheduled_start: string | Date;
    session_secret: string;
    course_code: string;
    course_title: string;
    section: string;
    venue_name: string;
  }>(
    `SELECT cs.id, cs.offering_id, cs.state, cs.opened_at, cs.scheduled_start, cs.session_secret,
            c.code AS course_code, c.title AS course_title, co.section,
            v.name AS venue_name
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN venues v ON v.id = cs.venue_id
      WHERE cs.id = $1`,
    [sessionId],
  );
  const session = sessRes.rows[0];
  if (!session) {
    throw new DomainError(
      "NOT_FOUND",
      "This QR code does not match any active class session.",
      404,
    );
  }

  if (session.state !== "open") {
    throw new DomainError(
      "SESSION_CLOSED",
      `Attendance scanning is closed for ${session.course_code} (session is "${session.state}").`,
      409,
      { state: session.state },
    );
  }

  const cfg = await getRuntimeConfig(db);

  // Verify HMAC signature & current/previous bucket strictly against server clock
  const tokenCheck = verifyQrToken({
    payload: params.token,
    expectedSessionId: session.id,
    sessionSecret: session.session_secret,
    ttlSeconds: cfg.TOKEN_TTL_SECONDS,
    nowMs: now.getTime(),
  });
  if (!tokenCheck.valid) {
    throw new DomainError(tokenCheck.code, tokenCheck.reason, 400);
  }

  // Check student registration in this course offering.
  // When ALLOW_UNREGISTERED_ATTENDANCE is enabled (ADR-007), unregistered students are allowed
  // to scan normally and are silently tagged 'unregistered_attendee' in PostgreSQL at submit.
  if (!cfg.ALLOW_UNREGISTERED_ATTENDANCE) {
    const regRes = await db.query<{ id: string }>(
      `SELECT id FROM registrations
        WHERE offering_id = $1 AND student_id = $2 AND status = 'registered'
        LIMIT 1`,
      [session.offering_id, params.student.id],
    );
    if (regRes.rows.length === 0) {
      throw new DomainError(
        "NOT_REGISTERED",
        `You are not registered for ${session.course_code} (${session.section}). If you recently added or carried over this course, speak to your lecturer or submit a portal registration check.`,
        403,
        { courseCode: session.course_code, offeringId: session.offering_id },
      );
    }
  }

  const sessionSummary = {
    id: session.id,
    offeringId: session.offering_id,
    courseCode: session.course_code,
    courseTitle: session.course_title,
    section: session.section,
    venueName: session.venue_name,
    openedAt: session.opened_at ? new Date(session.opened_at).toISOString() : null,
  };

  // Idempotency: if student already has a non-rejected attendance record, return it immediately
  const existingRes = await db.query<AttendanceRecordSummary>(
    `SELECT id, class_session_id, student_id, status, checked_in_at::text AS checked_in_at,
            proximity_confidence, verification_method, flags
       FROM attendance_records
      WHERE class_session_id = $1 AND student_id = $2`,
    [session.id, params.student.id],
  );
  const existing = existingRes.rows[0];
  if (existing && existing.status !== "rejected") {
    return {
      alreadyMarked: true,
      ticketId: null,
      expiresAt: null,
      ttlSeconds: null,
      proximityEnforcementEnabled: cfg.PROXIMITY_ENFORCEMENT_ENABLED,
      faceVerificationEnabled: cfg.FACE_VERIFICATION_ENABLED,
      faceStatus: "active",
      livenessChallenge: null,
      session: sessionSummary,
      existingRecord: sanitizeRecordForStudent(existing),
    };
  }

  // Check scan window before issuing attempt ticket
  const timing = evaluateAttendanceTiming({
    openedAt: session.opened_at ? new Date(session.opened_at) : null,
    scheduledStart: new Date(session.scheduled_start),
    checkedInAt: now,
    onTimeWindowMin: cfg.ON_TIME_WINDOW_MIN,
    scanWindowMin: cfg.SCAN_WINDOW_MIN,
  });
  if (!timing.allowed) {
    throw new DomainError("SCAN_WINDOW_CLOSED", timing.reason, 409, {
      elapsedMinutes: timing.elapsedMinutes,
      scanWindowMin: cfg.SCAN_WINDOW_MIN,
    });
  }

  const deviceHash = hashDeviceId(params.rawDeviceId);
  const expiresAt = new Date(now.getTime() + cfg.ATTEMPT_TICKET_TTL_SECONDS * 1000);

  const ticket = await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO devices (device_hash, first_seen, last_seen)
       VALUES ($1, $2, $2)
       ON CONFLICT (device_hash) DO UPDATE SET last_seen = EXCLUDED.last_seen, updated_at = NOW()`,
      [deviceHash, now.toISOString()],
    );

    const ins = await tx.query<{ id: string }>(
      `INSERT INTO attempt_tickets (session_id, student_id, device_id, ip, issued_at, expires_at, token_fresh)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        session.id,
        params.student.id,
        deviceHash,
        params.ip,
        now.toISOString(),
        expiresAt.toISOString(),
        tokenCheck.bucketAge === 0,
      ],
    );
    return ins.rows[0]!;
  });

  const tmplRes = await db.query<{ status: ValidateScanResult["faceStatus"] }>(
    `SELECT status FROM face_templates WHERE student_id = $1`,
    [params.student.id],
  );
  const faceStatus: ValidateScanResult["faceStatus"] =
    tmplRes.rows[0]?.status ?? "not_enrolled";

  const livenessChallenge =
    cfg.FACE_VERIFICATION_ENABLED && faceStatus === "active"
      ? await issueLivenessChallenge(db, {
          userId: params.student.id,
          purpose: "scan",
          ticketId: ticket.id,
          now,
        })
      : null;

  return {
    alreadyMarked: false,
    ticketId: ticket.id,
    expiresAt: expiresAt.toISOString(),
    ttlSeconds: cfg.ATTEMPT_TICKET_TTL_SECONDS,
    proximityEnforcementEnabled: cfg.PROXIMITY_ENFORCEMENT_ENABLED,
    faceVerificationEnabled: cfg.FACE_VERIFICATION_ENABLED,
    faceStatus,
    livenessChallenge,
    session: sessionSummary,
    existingRecord: null,
  };
}

/**
 * Step 2 of student scan flow (Section 6.2, 8 & 15):
 * Atomically consume single-use attempt_ticket bound to {student_id, session_id, device_id, ip},
 * compute authoritative Present/Late status from server clock, write one record per student per session.
 */
export async function submitAttendanceAttempt(
  db: DatabaseClient,
  params: {
    ticketId: string;
    student: AuthenticatedUser;
    rawDeviceId: string;
    ip: string;
    userAgent: string | null;
    idempotencyKey?: string;
    proximity?: ClientProximityPayload;
    face?: {
      challengeId: string;
      frames: FaceCaptureFrame[];
    };
    faceVerifier?: FaceVerifier;
    now?: Date;
  },
): Promise<SubmitScanResult> {
  const now = params.now ?? new Date();
  const deviceHash = hashDeviceId(params.rawDeviceId);

  const ticketRes = await db.query<{
    id: string;
    session_id: string;
    student_id: string;
    device_id: string;
    ip: string;
    expires_at: string | Date;
    consumed_at: string | Date | null;
    idempotency_key: string | null;
    token_fresh: boolean;
  }>(
    `SELECT id, session_id, student_id, device_id, ip, expires_at, consumed_at, idempotency_key, token_fresh
       FROM attempt_tickets
      WHERE id = $1`,
    [params.ticketId],
  );
  const ticket = ticketRes.rows[0];
  if (!ticket) {
    throw new DomainError(
      "TICKET_INVALID",
      "Your scan ticket is invalid. Please scan the live QR code again.",
      400,
    );
  }

  // Enforce strict ticket binding: {student_id, device_id, ip} (Section 8)
  if (ticket.student_id !== params.student.id) {
    await writeAuditLog(db, {
      actorId: params.student.id,
      action: "scan.ticket_student_mismatch",
      entityType: "attempt_ticket",
      entityId: ticket.id,
      after: { ticketOwnerId: ticket.student_id, attemptedById: params.student.id },
      ip: params.ip,
    });
    throw new DomainError(
      "TICKET_BINDING_MISMATCH",
      "This scan ticket belongs to another student account and cannot be shared.",
      403,
    );
  }

  if (ticket.device_id !== deviceHash) {
    await writeAuditLog(db, {
      actorId: params.student.id,
      action: "scan.ticket_device_mismatch",
      entityType: "attempt_ticket",
      entityId: ticket.id,
      after: { reason: "device_mismatch" },
      ip: params.ip,
    });
    throw new DomainError(
      "TICKET_BINDING_MISMATCH",
      "This scan ticket is bound to a different device. Please scan the live QR on this phone.",
      403,
    );
  }

  if (ticket.ip !== params.ip) {
    await writeAuditLog(db, {
      actorId: params.student.id,
      action: "scan.ticket_ip_mismatch",
      entityType: "attempt_ticket",
      entityId: ticket.id,
      after: { reason: "ip_mismatch" },
      ip: params.ip,
    });
    throw new DomainError(
      "TICKET_BINDING_MISMATCH",
      "Your network changed during check-in. Please re-scan the live QR code.",
      403,
    );
  }

  // Load session + venue proximity configuration
  const sessRes = await db.query<{
    id: string;
    offering_id: string;
    state: string;
    opened_at: string | Date | null;
    scheduled_start: string | Date;
    course_code: string;
    course_title: string;
    venue_id: string;
    venue_name: string;
    venue_lat: number | null;
    venue_lng: number | null;
    venue_tolerance_m: number;
    venue_network_cidrs: string[];
    venue_proximity_policy: VenueProximityTarget["proximityPolicy"] | null;
  }>(
    `SELECT cs.id, cs.offering_id, cs.state, cs.opened_at, cs.scheduled_start,
            c.code AS course_code, c.title AS course_title,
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
    [ticket.session_id],
  );
  const session = sessRes.rows[0];
  if (!session) {
    throw new DomainError("NOT_FOUND", "Class session not found.", 404);
  }

  // Handle already-consumed ticket:
  // - Safe network retry with matching idempotencyKey returns existing record idempotently (Section 15)
  // - Replay/reuse without matching idempotencyKey is rejected with 409 TICKET_REUSED (Section 8 & 19)
  if (ticket.consumed_at !== null) {
    if (
      params.idempotencyKey &&
      ticket.idempotency_key &&
      params.idempotencyKey === ticket.idempotency_key
    ) {
      const existingRes = await db.query<AttendanceRecordSummary>(
        `SELECT id, class_session_id, student_id, status, checked_in_at::text AS checked_in_at,
                proximity_confidence, verification_method, flags
           FROM attendance_records
          WHERE class_session_id = $1 AND student_id = $2`,
        [session.id, params.student.id],
      );
      if (existingRes.rows[0]) {
        return {
          idempotent: true,
          record: sanitizeRecordForStudent(existingRes.rows[0]),
          session: {
            id: session.id,
            courseCode: session.course_code,
            courseTitle: session.course_title,
            venueName: session.venue_name,
          },
          message: `Attendance already recorded as ${existingRes.rows[0].status.toUpperCase()} for ${session.course_code}.`,
        };
      }
    }

    await writeAuditLog(db, {
      actorId: params.student.id,
      action: "scan.ticket_reused",
      entityType: "attempt_ticket",
      entityId: ticket.id,
      ip: params.ip,
    });
    throw new DomainError(
      "TICKET_REUSED",
      "This scan ticket has already been used and cannot be replayed.",
      409,
    );
  }

  if (now.getTime() > new Date(ticket.expires_at).getTime()) {
    throw new DomainError(
      "TICKET_EXPIRED",
      "Your scan ticket expired before submission. Please scan the live QR code again.",
      400,
    );
  }

  if (session.state !== "open") {
    throw new DomainError(
      "SESSION_CLOSED",
      `This class session (${session.course_code}) closed before your check-in was submitted.`,
      409,
    );
  }

  const cfg = await getRuntimeConfig(db);

  // Check whether student is registered for this offering (silently tag if unregistered & allowed)
  const regCheckRes = await db.query<{ id: string }>(
    `SELECT id FROM registrations
      WHERE offering_id = $1 AND student_id = $2 AND status = 'registered'
      LIMIT 1`,
    [session.offering_id, params.student.id],
  );
  const isRegistered = regCheckRes.rows.length > 0;
  if (!isRegistered && !cfg.ALLOW_UNREGISTERED_ATTENDANCE) {
    throw new DomainError(
      "NOT_REGISTERED",
      `You are not registered for ${session.course_code}.`,
      403,
      { courseCode: session.course_code, offeringId: session.offering_id },
    );
  }

  const timing = evaluateAttendanceTiming({
    openedAt: session.opened_at ? new Date(session.opened_at) : null,
    scheduledStart: new Date(session.scheduled_start),
    checkedInAt: now,
    onTimeWindowMin: cfg.ON_TIME_WINDOW_MIN,
    scanWindowMin: cfg.SCAN_WINDOW_MIN,
  });
  if (!timing.allowed) {
    throw new DomainError("SCAN_WINDOW_CLOSED", timing.reason, 409);
  }

  // Step A: Face & active liveness verification (runs before consuming ticket so retries stay possible)
  const faceOutcome = await verifyStudentFaceAtScan(db, {
    studentId: params.student.id,
    ticketId: ticket.id,
    challengeId: params.face?.challengeId,
    frames: params.face?.frames,
    ip: params.ip,
    verifier: params.faceVerifier,
    now,
  });

  // Step B: Proximity confidence evaluation (configurable via PROXIMITY_ENFORCEMENT_ENABLED)
  const clientProximity: ClientProximityPayload = params.proximity ?? {
    locationStatus: "unavailable",
    lat: null,
    lng: null,
    accuracyM: null,
  };

  const proximityOutcome = cfg.PROXIMITY_ENFORCEMENT_ENABLED
    ? await runProximityVerification({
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
        client: clientProximity,
        tokenFresh: ticket.token_fresh,
        gpsMaxAcceptedAccuracyM: cfg.GPS_MAX_ACCEPTED_ACCURACY_M,
        campusMaxDistanceM: cfg.CAMPUS_MAX_DISTANCE_M,
      })
    : {
        confidence: "unchecked" as const,
        action: "accept" as const,
        networkMatched: false,
        distanceToVenueM: null,
        flags: [] as string[],
        reason: "Verified via live rotating QR (proximity enforcement suspended).",
        signals: [],
      };

  const combinedFlags = Array.from(
    new Set([
      ...proximityOutcome.flags,
      ...faceOutcome.flags,
      ...(!isRegistered ? [UNREGISTERED_ATTENDEE_FLAG] : []),
      ...(timing.status === "late" &&
      (proximityOutcome.action === "pending_review" || faceOutcome.mode === "opted_out")
        ? ["arrived_late"]
        : []),
    ]),
  );

  const finalStatus: AttendanceStatus =
    proximityOutcome.action === "reject"
      ? "rejected"
      : proximityOutcome.action === "pending_review" || faceOutcome.mode === "opted_out"
        ? "pending_review"
        : timing.status;

  const finalFlags = combinedFlags;

  const txResult = await db.transaction(async (tx) => {
    // Atomically consume single-use ticket
    const consumeRes = await tx.query<{ id: string }>(
      `UPDATE attempt_tickets
          SET consumed_at = $2,
              idempotency_key = COALESCE($3, idempotency_key)
        WHERE id = $1 AND consumed_at IS NULL
        RETURNING id`,
      [ticket.id, now.toISOString(), params.idempotencyKey ?? null],
    );
    if (consumeRes.rows.length === 0) {
      throw new DomainError(
        "TICKET_REUSED",
        "This scan ticket was already consumed.",
        409,
      );
    }

    // Write attendance record idempotently (unique on class_session_id, student_id).
    // Stores ONLY face_score & liveness_passed (never raw frames on accepted scans).
    const insertRes = await tx.query<AttendanceRecordSummary>(
      `INSERT INTO attendance_records (
         class_session_id, student_id, status, checked_in_at,
         proximity_confidence, network_matched,
         gps_lat, gps_lng, gps_accuracy_m, distance_to_venue_m,
         device_id, ip, user_agent,
         face_score, liveness_passed,
         verification_method, flags
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'scan', $16)
       ON CONFLICT (class_session_id, student_id)
       DO UPDATE SET
         status = EXCLUDED.status,
         checked_in_at = EXCLUDED.checked_in_at,
         proximity_confidence = EXCLUDED.proximity_confidence,
         network_matched = EXCLUDED.network_matched,
         gps_lat = EXCLUDED.gps_lat,
         gps_lng = EXCLUDED.gps_lng,
         gps_accuracy_m = EXCLUDED.gps_accuracy_m,
         distance_to_venue_m = EXCLUDED.distance_to_venue_m,
         device_id = EXCLUDED.device_id,
         ip = EXCLUDED.ip,
         user_agent = EXCLUDED.user_agent,
         face_score = EXCLUDED.face_score,
         liveness_passed = EXCLUDED.liveness_passed,
         flags = EXCLUDED.flags,
         updated_at = NOW()
       WHERE attendance_records.status = 'rejected'
       RETURNING id, class_session_id, student_id, status, checked_in_at::text AS checked_in_at,
                 proximity_confidence, verification_method, face_score, liveness_passed, flags`,
      [
        session.id,
        params.student.id,
        finalStatus,
        now.toISOString(),
        proximityOutcome.confidence,
        proximityOutcome.networkMatched,
        clientProximity.lat ?? null,
        clientProximity.lng ?? null,
        clientProximity.accuracyM ?? null,
        proximityOutcome.distanceToVenueM,
        deviceHash,
        params.ip,
        params.userAgent ? params.userAgent.slice(0, 255) : null,
        faceOutcome.faceScore,
        faceOutcome.livenessPassed,
        finalFlags,
      ],
    );

    let record = insertRes.rows[0];
    let idempotent = false;
    let sharedDeviceTriggered = false;

    if (!record) {
      idempotent = true;
      const existing = await tx.query<AttendanceRecordSummary>(
        `SELECT id, class_session_id, student_id, status, checked_in_at::text AS checked_in_at,
                proximity_confidence, verification_method, face_score, liveness_passed, flags
           FROM attendance_records
          WHERE class_session_id = $1 AND student_id = $2`,
        [session.id, params.student.id],
      );
      record = existing.rows[0]!;
    } else {
      // Section 6.5 & 18: Shared-device cap rule.
      // If a single device marks attendance for more students than allowed in this session,
      // set ALL of those records to pending_review with the 'shared_device' flag.
      if (finalStatus !== "rejected") {
        const devCountRes = await tx.query<{ c: number }>(
          `SELECT COUNT(DISTINCT student_id)::int AS c
             FROM attendance_records
            WHERE class_session_id = $1
              AND device_id = $2
              AND status <> 'rejected'`,
          [session.id, deviceHash],
        );
        const studentsOnDevice = Number(devCountRes.rows[0]?.c ?? 1);
        if (studentsOnDevice > cfg.DEVICE_MAX_STUDENTS_PER_SESSION) {
          sharedDeviceTriggered = true;
          await tx.query(
            `UPDATE attendance_records
                SET status = 'pending_review',
                    flags = CASE
                      WHEN NOT ('shared_device' = ANY(flags)) THEN array_append(flags, 'shared_device')
                      ELSE flags
                    END,
                    updated_at = NOW()
              WHERE class_session_id = $1
                AND device_id = $2
                AND status <> 'rejected'`,
            [session.id, deviceHash],
          );

          await tx.query(
            `UPDATE devices
                SET flags = CASE
                  WHEN NOT ('shared_device' = ANY(flags)) THEN array_append(flags, 'shared_device')
                  ELSE flags
                END
              WHERE device_hash = $1`,
            [deviceHash],
          );

          const refreshed = await tx.query<AttendanceRecordSummary>(
            `SELECT id, class_session_id, student_id, status, checked_in_at::text AS checked_in_at,
                    proximity_confidence, verification_method, face_score, liveness_passed, flags
               FROM attendance_records
              WHERE id = $1`,
            [record.id],
          );
          record = refreshed.rows[0]!;

          await writeAuditLog(tx, {
            actorId: params.student.id,
            action: "attendance.shared_device_flagged",
            entityType: "class_session",
            entityId: session.id,
            after: {
              studentsOnDevice,
              maxAllowed: cfg.DEVICE_MAX_STUDENTS_PER_SESSION,
              recordId: record.id,
            },
            ip: params.ip,
          });
        }
      }

      await writeAuditLog(tx, {
        actorId: params.student.id,
        action: finalStatus === "rejected" ? "attendance.rejected_proximity" : "attendance.check_in",
        entityType: "attendance_record",
        entityId: record.id,
        after: {
          class_session_id: session.id,
          status: record.status,
          checked_in_at: record.checked_in_at,
          proximity_confidence: proximityOutcome.confidence,
          network_matched: proximityOutcome.networkMatched,
          distance_to_venue_m: proximityOutcome.distanceToVenueM,
          face_score: faceOutcome.faceScore,
          liveness_passed: faceOutcome.livenessPassed,
          registered: isRegistered,
          flags: record.flags,
          verification_method: "scan",
        },
        ip: params.ip,
      });
    }

    return { record, idempotent, sharedDeviceTriggered };
  });

  if (proximityOutcome.action === "reject" && !txResult.idempotent) {
    throw new DomainError("LOW_PROXIMITY", proximityOutcome.reason, 403, {
      recordId: txResult.record.id,
      confidence: proximityOutcome.confidence,
      flags: finalFlags,
      distanceToVenueM: proximityOutcome.distanceToVenueM,
    });
  }

  const label =
    txResult.record.status === "present"
      ? "Present"
      : txResult.record.status === "late"
        ? "Late"
        : txResult.record.status === "pending_review"
          ? "Pending review"
          : txResult.record.status;

  return {
    idempotent: txResult.idempotent,
    record: sanitizeRecordForStudent(txResult.record),
    session: {
      id: session.id,
      courseCode: session.course_code,
      courseTitle: session.course_title,
      venueName: session.venue_name,
    },
    message: txResult.idempotent
      ? `Already checked in as ${label} for ${session.course_code}.`
      : txResult.sharedDeviceTriggered
        ? `Check-in recorded as Pending review because this phone was used for more than ${cfg.DEVICE_MAX_STUDENTS_PER_SESSION} student(s) in this session.`
        : faceOutcome.mode === "opted_out"
          ? "Recorded as Pending review under the supervised non-biometric verification path."
          : txResult.record.status === "pending_review"
            ? proximityOutcome.reason
            : txResult.record.status === "present"
              ? `Marked Present for ${session.course_code} at ${session.venue_name}.`
              : `Marked Late for ${session.course_code} (${timing.elapsedMinutes} min after session start).`,
  };
}

/**
 * Live session attendance list & counts for Lecturer / HOD / Admin / Auditor (Section 11).
 */
export async function getSessionAttendanceForStaff(
  db: DatabaseClient,
  sessionId: string,
  actor: AuthenticatedUser,
) {
  const sessRes = await db.query<{
    id: string;
    offering_id: string;
    lecturer_id: string;
    state: string;
    session_date: string;
    scheduled_start: string;
    scheduled_end: string;
    opened_at: string | null;
    closed_at: string | null;
    course_code: string;
    course_title: string;
    section: string;
    department_id: string;
    venue_name: string;
  }>(
    `SELECT cs.id, cs.offering_id, cs.lecturer_id, cs.state,
            cs.session_date::text AS session_date,
            cs.scheduled_start::text AS scheduled_start,
            cs.scheduled_end::text AS scheduled_end,
            cs.opened_at::text AS opened_at,
            cs.closed_at::text AS closed_at,
            c.code AS course_code, c.title AS course_title, c.department_id,
            co.section, v.name AS venue_name
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN venues v ON v.id = cs.venue_id
      WHERE cs.id = $1`,
    [sessionId],
  );
  const session = sessRes.rows[0];
  if (!session) throw new DomainError("NOT_FOUND", "Class session not found.", 404);

  if (actor.role !== "admin" && actor.role !== "auditor") {
    if (actor.role === "hod") {
      const ok = await canAccessDepartment(db, actor, session.department_id);
      if (!ok) throw new DomainError("FORBIDDEN", "Session belongs to another department.", 403);
    } else if (actor.role === "lecturer") {
      const ok =
        session.lecturer_id === actor.id ||
        (await isLecturerAssignedToOffering(db, session.offering_id, actor.id));
      if (!ok) throw new DomainError("FORBIDDEN", "You can only view your own session attendance.", 403);
    } else {
      throw new DomainError("FORBIDDEN", "Insufficient permissions.", 403);
    }
  }

  const [recordsRes, totalRegRes] = await Promise.all([
    db.query<{
      id: string;
      student_id: string;
      matric_no: string;
      student_name: string;
      student_level: number | null;
      status: AttendanceStatus;
      checked_in_at: string;
      proximity_confidence: string;
      verification_method: string;
      flags: string[];
    }>(
      `SELECT ar.id, ar.student_id, u.matric_or_staff_no AS matric_no,
              u.name AS student_name, u.level AS student_level,
              ar.status, ar.checked_in_at::text AS checked_in_at,
              ar.proximity_confidence, ar.verification_method, ar.flags
         FROM attendance_records ar
         JOIN users u ON u.id = ar.student_id
        WHERE ar.class_session_id = $1
        ORDER BY ar.checked_in_at ASC`,
      [sessionId],
    ),
    db.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM registrations WHERE offering_id = $1 AND status = 'registered'`,
      [session.offering_id],
    ),
  ]);

  const counts = {
    totalRegistered: Number(totalRegRes.rows[0]?.c ?? 0),
    present: recordsRes.rows.filter((r) => r.status === "present").length,
    late: recordsRes.rows.filter((r) => r.status === "late").length,
    pendingReview: recordsRes.rows.filter((r) => r.status === "pending_review").length,
    leftEarly: recordsRes.rows.filter((r) => r.status === "left_early").length,
    rejected: recordsRes.rows.filter((r) => r.status === "rejected").length,
    unregisteredAttendees: recordsRes.rows.filter((r) =>
      r.flags.includes(UNREGISTERED_ATTENDEE_FLAG),
    ).length,
    totalCheckedIn: recordsRes.rows.filter((r) =>
      ["present", "late", "pending_review", "left_early"].includes(r.status),
    ).length,
  };

  return {
    session: {
      id: session.id,
      offeringId: session.offering_id,
      courseCode: session.course_code,
      courseTitle: session.course_title,
      section: session.section,
      venueName: session.venue_name,
      state: session.state,
      sessionDate: session.session_date,
      openedAt: session.opened_at,
      closedAt: session.closed_at,
    },
    counts,
    records: recordsRes.rows,
  };
}

/**
 * Student's own attendance summary across all registered offerings (Section 11).
 * Cancelled sessions are excluded from the denominator.
 */
export async function getStudentAttendanceOverview(db: DatabaseClient, studentId: string) {
  const cfg = await getRuntimeConfig(db);

  const res = await db.query<{
    offering_id: string;
    course_code: string;
    course_title: string;
    units: number;
    section: string;
    registration_type: string;
    held_sessions: number;
    cancelled_sessions: number;
    present_count: number;
    late_count: number;
    pending_count: number;
  }>(
    `SELECT co.id AS offering_id,
            c.code AS course_code,
            c.title AS course_title,
            c.units,
            co.section,
            r.registration_type,
            COUNT(DISTINCT cs.id) FILTER (WHERE cs.state IN ('open', 'closed'))::int AS held_sessions,
            COUNT(DISTINCT cs.id) FILTER (WHERE cs.state = 'cancelled')::int AS cancelled_sessions,
            COUNT(DISTINCT ar.id) FILTER (WHERE ar.status = 'present' AND cs.state IN ('open', 'closed'))::int AS present_count,
            COUNT(DISTINCT ar.id) FILTER (WHERE ar.status = 'late' AND cs.state IN ('open', 'closed'))::int AS late_count,
            COUNT(DISTINCT ar.id) FILTER (WHERE ar.status = 'pending_review' AND cs.state IN ('open', 'closed'))::int AS pending_count
       FROM registrations r
       JOIN course_offerings co ON co.id = r.offering_id
       JOIN courses c ON c.id = co.course_id
       LEFT JOIN class_sessions cs ON cs.offering_id = co.id
       LEFT JOIN attendance_records ar ON ar.class_session_id = cs.id AND ar.student_id = r.student_id
      WHERE r.student_id = $1 AND r.status = 'registered'
      GROUP BY co.id, c.code, c.title, c.units, co.section, r.registration_type
      ORDER BY c.code ASC`,
    [studentId],
  );

  const courses = res.rows.map((row) => {
    const held = Number(row.held_sessions);
    const present = Number(row.present_count);
    const late = Number(row.late_count);
    const attended = cfg.LATE_COUNTS_FULLY ? present + late : present;
    const percentage = held === 0 ? 100 : Math.round((attended / held) * 1000) / 10;

    return {
      offeringId: row.offering_id,
      courseCode: row.course_code,
      courseTitle: row.course_title,
      units: row.units,
      section: row.section,
      registrationType: row.registration_type,
      heldSessions: held,
      cancelledSessions: Number(row.cancelled_sessions),
      presentCount: present,
      lateCount: late,
      pendingCount: Number(row.pending_count),
      attendancePct: percentage,
      eligible: held === 0 || percentage >= cfg.ELIGIBILITY_THRESHOLD_PCT,
    };
  });

  return {
    eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
    lateCountsFully: cfg.LATE_COUNTS_FULLY,
    courses,
  };
}

/**
 * Student's detailed attendance history for a single registered offering.
 */
export async function getStudentOfferingAttendance(
  db: DatabaseClient,
  studentId: string,
  offeringId: string,
) {
  const reg = await db.query<{ id: string }>(
    `SELECT id FROM registrations WHERE offering_id = $1 AND student_id = $2`,
    [offeringId, studentId],
  );
  if (reg.rows.length === 0) {
    throw new DomainError("FORBIDDEN", "You are not registered for this course offering.", 403);
  }

  const sessionsRes = await db.query<{
    session_id: string;
    session_date: string;
    scheduled_start: string;
    scheduled_end: string;
    session_state: string;
    venue_name: string;
    record_id: string | null;
    attendance_status: string | null;
    checked_in_at: string | null;
    flags: string[] | null;
  }>(
    `SELECT cs.id AS session_id,
            cs.session_date::text AS session_date,
            cs.scheduled_start::text AS scheduled_start,
            cs.scheduled_end::text AS scheduled_end,
            cs.state AS session_state,
            v.name AS venue_name,
            ar.id AS record_id,
            ar.status AS attendance_status,
            ar.checked_in_at::text AS checked_in_at,
            ar.flags
       FROM class_sessions cs
       JOIN venues v ON v.id = cs.venue_id
       LEFT JOIN attendance_records ar
         ON ar.class_session_id = cs.id AND ar.student_id = $2
      WHERE cs.offering_id = $1
      ORDER BY cs.scheduled_start DESC`,
    [offeringId, studentId],
  );

  return { offeringId, sessions: sessionsRes.rows };
}
