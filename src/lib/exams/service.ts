import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { canAccessDepartment, getUserDepartmentScopes } from "@/lib/auth/rbac";
import { getRuntimeConfig } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import { DomainError, isLecturerAssignedToOffering } from "@/lib/sessions/service";
import { institutionLocalToUtc } from "@/lib/sessions/state-machine";
import { calculateAttendanceMetrics } from "@/lib/reports/calc";
import { buildCsvDocument } from "@/lib/reports/csv";
import { signExamPassToken, verifyExamPassToken } from "@/lib/exams/pass-tokens";

export type ExamType = "mid_semester" | "final" | "resit" | "practical";
export type ExamSessionState = "scheduled" | "open" | "closed";
export type ExamAdmissionDecision = "admitted" | "denied";

export interface StudentExamPassProfile {
  studentId: string;
  matricNo: string;
  name: string;
  email: string;
  departmentCode: string | null;
  departmentName: string | null;
  level: number | null;
  onboarded: boolean;
  passVersion: number;
  programme: string | null;
  phone: string | null;
  passportPhotoData: string | null;
  photoLocked: boolean;
  onboardedAt: string | null;
  qrPassToken: string;
}

export interface ExamSessionSummary {
  id: string;
  offering_id: string;
  course_code: string;
  course_title: string;
  section: string;
  department_id: string;
  department_code: string;
  venue_id: string;
  venue_name: string;
  venue_building: string;
  exam_date: string;
  scheduled_start: string;
  scheduled_end: string;
  exam_type: ExamType;
  state: ExamSessionState;
  opened_at: string | null;
  closed_at: string | null;
  note: string | null;
  admitted_count: number;
  denied_count: number;
  registered_count: number;
}

export interface ExamLookupWarning {
  code: "unregistered" | "below_eligibility" | "no_passport_photo";
  label: string;
}

export interface ExamStudentLookupResult {
  examSession: {
    id: string;
    courseCode: string;
    courseTitle: string;
    section: string;
    venueName: string;
    examType: ExamType;
    examDate: string;
    state: ExamSessionState;
  };
  student: {
    id: string;
    matricNo: string;
    name: string;
    email: string;
    departmentCode: string | null;
    departmentName: string | null;
    level: number | null;
    programme: string | null;
    phone: string | null;
    passportPhotoData: string | null;
    onboarded: boolean;
    passVersion: number;
  };
  verification: {
    isRegistered: boolean;
    heldLectureSessions: number;
    attendedLectureSessions: number;
    lectureAttendancePct: number | null;
    eligibilityThresholdPct: number;
    belowEligibility: boolean;
    warnings: ExamLookupWarning[];
  };
  existingRecord: {
    id: string;
    decision: ExamAdmissionDecision;
    admittedAt: string;
    invigilatorName: string;
    bookletOrSeatNo: string | null;
    overrideReason: string | null;
  } | null;
}

const MAX_PHOTO_DATA_URL_LEN = 450_000; // ~330 KB raw JPEG/WebP

function validatePassportPhotoDataUrl(dataUrl: string | null | undefined): string | null {
  if (!dataUrl || !dataUrl.trim()) return null;
  const trimmed = dataUrl.trim();
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Passport photograph must be a valid JPEG, PNG, or WebP image.",
      400,
    );
  }
  if (trimmed.length > MAX_PHOTO_DATA_URL_LEN) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Passport photograph is too large. Please capture or upload a smaller image (max ~300 KB).",
      400,
    );
  }
  return trimmed;
}

/**
 * Load a student's exam onboarding profile and generate their signed printable QR pass token.
 */
export async function getStudentExamPassProfile(
  db: DatabaseClient,
  studentId: string,
): Promise<StudentExamPassProfile> {
  const res = await db.query<{
    id: string;
    matric_or_staff_no: string;
    name: string;
    email: string;
    level: number | null;
    department_code: string | null;
    department_name: string | null;
    pass_version: number | null;
    programme: string | null;
    phone: string | null;
    passport_photo_data: string | null;
    photo_locked: boolean | null;
    onboarded_at: string | null;
  }>(
    `SELECT u.id, u.matric_or_staff_no, u.name, u.email, u.level,
            d.code AS department_code, d.name AS department_name,
            p.pass_version, p.programme, p.phone, p.passport_photo_data,
            p.photo_locked, p.onboarded_at::text AS onboarded_at
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN student_exam_passes p ON p.student_id = u.id
      WHERE u.id = $1`,
    [studentId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", "Student account not found.", 404);
  }

  const passVersion = row.pass_version ?? 1;
  const onboarded = row.pass_version !== null;

  return {
    studentId: row.id,
    matricNo: row.matric_or_staff_no,
    name: row.name,
    email: row.email,
    departmentCode: row.department_code,
    departmentName: row.department_name,
    level: row.level,
    onboarded,
    passVersion,
    programme: row.programme,
    phone: row.phone,
    passportPhotoData: row.passport_photo_data,
    photoLocked: Boolean(row.photo_locked),
    onboardedAt: row.onboarded_at,
    qrPassToken: signExamPassToken({ studentId: row.id, passVersion }),
  };
}

/**
 * Student self-onboarding for Examination QR Pass (flexible — immediately active & printable).
 */
export async function upsertStudentExamPass(
  db: DatabaseClient,
  params: {
    student: AuthenticatedUser;
    programme?: string | null;
    phone?: string | null;
    passportPhotoData?: string | null;
    keepExistingPhoto?: boolean;
    ip: string;
  },
): Promise<StudentExamPassProfile> {
  const existingRes = await db.query<{
    pass_version: number;
    passport_photo_data: string | null;
    photo_locked: boolean;
  }>(
    `SELECT pass_version, passport_photo_data, photo_locked
       FROM student_exam_passes
      WHERE student_id = $1`,
    [params.student.id],
  );
  const existing = existingRes.rows[0];

  let nextPhoto: string | null;
  if (params.keepExistingPhoto && existing) {
    nextPhoto = existing.passport_photo_data;
  } else {
    const validatedPhoto = validatePassportPhotoDataUrl(params.passportPhotoData);
    if (existing?.photo_locked && validatedPhoto !== existing.passport_photo_data) {
      throw new DomainError(
        "FORBIDDEN",
        "Your passport photograph has been locked by the Registrar. Contact ICT/Registrar to update it.",
        403,
      );
    }
    nextPhoto = validatedPhoto;
  }

  const programme = params.programme?.trim() || null;
  const phone = params.phone?.trim() || null;

  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO student_exam_passes (
         student_id, pass_version, programme, phone, passport_photo_data, onboarded_at
       )
       VALUES ($1, 1, $2, $3, $4, NOW())
       ON CONFLICT (student_id)
       DO UPDATE SET
         programme = EXCLUDED.programme,
         phone = EXCLUDED.phone,
         passport_photo_data = EXCLUDED.passport_photo_data,
         updated_at = NOW()`,
      [params.student.id, programme, phone, nextPhoto],
    );

    await writeAuditLog(tx, {
      actorId: params.student.id,
      action: existing ? "exam_pass.profile_updated" : "exam_pass.onboarded",
      entityType: "student_exam_pass",
      entityId: params.student.id,
      after: {
        programme,
        hasPassportPhoto: Boolean(nextPhoto),
        passVersion: existing?.pass_version ?? 1,
      },
      ip: params.ip,
    });
  });

  return getStudentExamPassProfile(db, params.student.id);
}

/**
 * Admin / Registrar action: Reissue a lost/compromised QR pass (increments pass_version so
 * the old printed paper QR is immediately rejected) and/or lock/unlock passport photo.
 */
export async function reissueOrLockStudentExamPass(
  db: DatabaseClient,
  params: {
    studentId: string;
    reissuePass?: boolean;
    photoLocked?: boolean;
    actor: AuthenticatedUser;
    ip: string;
  },
): Promise<StudentExamPassProfile> {
  if (params.actor.role !== "admin") {
    throw new DomainError("FORBIDDEN", "Only Admin/Registrar can reissue or lock exam passes.", 403);
  }

  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO student_exam_passes (student_id, pass_version, photo_locked, onboarded_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (student_id)
       DO UPDATE SET
         pass_version = CASE WHEN $4 THEN student_exam_passes.pass_version + 1 ELSE student_exam_passes.pass_version END,
         photo_locked = COALESCE($5, student_exam_passes.photo_locked),
         updated_at = NOW()`,
      [
        params.studentId,
        params.reissuePass ? 2 : 1,
        params.photoLocked ?? false,
        Boolean(params.reissuePass),
        params.photoLocked ?? null,
      ],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: params.reissuePass ? "exam_pass.reissued" : "exam_pass.lock_updated",
      entityType: "student_exam_pass",
      entityId: params.studentId,
      after: {
        reissuePass: Boolean(params.reissuePass),
        photoLocked: params.photoLocked ?? null,
      },
      ip: params.ip,
    });
  });

  return getStudentExamPassProfile(db, params.studentId);
}

async function assertCanAccessExamSession(
  db: DatabaseClient,
  examSessionId: string,
  user: AuthenticatedUser,
  options?: { requireWrite?: boolean },
) {
  const res = await db.query<{
    id: string;
    offering_id: string;
    venue_id: string;
    exam_date: string;
    scheduled_start: string;
    scheduled_end: string;
    exam_type: ExamType;
    state: ExamSessionState;
    opened_at: string | null;
    closed_at: string | null;
    note: string | null;
    course_code: string;
    course_title: string;
    section: string;
    department_id: string;
    department_code: string;
    venue_name: string;
    venue_building: string;
  }>(
    `SELECT es.id, es.offering_id, es.venue_id,
            es.exam_date::text AS exam_date,
            es.scheduled_start::text AS scheduled_start,
            es.scheduled_end::text AS scheduled_end,
            es.exam_type, es.state,
            es.opened_at::text AS opened_at,
            es.closed_at::text AS closed_at,
            es.note,
            c.code AS course_code, c.title AS course_title,
            co.section, c.department_id, d.code AS department_code,
            v.name AS venue_name, v.building AS venue_building
       FROM exam_sessions es
       JOIN course_offerings co ON co.id = es.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN departments d ON d.id = c.department_id
       JOIN venues v ON v.id = es.venue_id
      WHERE es.id = $1`,
    [examSessionId],
  );
  const exam = res.rows[0];
  if (!exam) {
    throw new DomainError("NOT_FOUND", "Exam session not found.", 404);
  }

  if (options?.requireWrite && user.role === "auditor") {
    throw new DomainError("FORBIDDEN", "Auditors have read-only access to examination registers.", 403);
  }

  if (user.role === "admin" || user.role === "auditor") {
    return exam;
  }

  if (user.role === "hod") {
    const ok = await canAccessDepartment(db, user, exam.department_id);
    if (ok) return exam;
  }

  if (user.role === "lecturer" || user.role === "hod") {
    const [invRes, assignedOffering] = await Promise.all([
      db.query<{ user_id: string }>(
        `SELECT user_id FROM exam_invigilators WHERE exam_session_id = $1 AND user_id = $2`,
        [exam.id, user.id],
      ),
      isLecturerAssignedToOffering(db, exam.offering_id, user.id),
    ]);
    if (invRes.rows.length > 0 || assignedOffering) {
      return exam;
    }
  }

  throw new DomainError(
    "FORBIDDEN",
    "You are not assigned as an examiner/invigilator for this exam session.",
    403,
  );
}

/**
 * Create an Examination Session (Admin, HOD, or assigned Lecturer) and auto-assign invigilators.
 */
export async function createExamSession(
  db: DatabaseClient,
  params: {
    offeringId: string;
    venueId: string;
    examDate: string; // YYYY-MM-DD
    startTime: string; // HH:MM
    endTime: string; // HH:MM
    examType?: ExamType;
    openImmediately?: boolean;
    invigilatorIds?: string[];
    note?: string;
    actor: AuthenticatedUser;
    ip: string;
  },
): Promise<ExamSessionSummary> {
  if (!["admin", "hod", "lecturer"].includes(params.actor.role)) {
    throw new DomainError("FORBIDDEN", "Insufficient permissions to create exam sessions.", 403);
  }

  const offRes = await db.query<{
    id: string;
    department_id: string;
    course_code: string;
  }>(
    `SELECT co.id, c.department_id, c.code AS course_code
       FROM course_offerings co
       JOIN courses c ON c.id = co.course_id
      WHERE co.id = $1`,
    [params.offeringId],
  );
  const off = offRes.rows[0];
  if (!off) throw new DomainError("NOT_FOUND", "Course offering not found.", 404);

  if (params.actor.role === "hod") {
    const ok = await canAccessDepartment(db, params.actor, off.department_id);
    if (!ok) throw new DomainError("FORBIDDEN", "Course belongs to another department.", 403);
  } else if (params.actor.role === "lecturer") {
    const ok = await isLecturerAssignedToOffering(db, params.offeringId, params.actor.id);
    if (!ok) throw new DomainError("FORBIDDEN", "You are not assigned to this course offering.", 403);
  }

  const startUtc = institutionLocalToUtc(params.examDate, params.startTime);
  const endUtc = institutionLocalToUtc(params.examDate, params.endTime);
  if (endUtc <= startUtc) {
    throw new DomainError("VALIDATION_ERROR", "Exam end time must be after start time.", 400);
  }

  const initialState: ExamSessionState = params.openImmediately ? "open" : "scheduled";

  const createdId = await db.transaction(async (tx) => {
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO exam_sessions (
         offering_id, venue_id, exam_date, scheduled_start, scheduled_end,
         exam_type, state, opened_at, created_by, note
       )
       VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        params.offeringId,
        params.venueId,
        params.examDate,
        startUtc.toISOString(),
        endUtc.toISOString(),
        params.examType ?? "final",
        initialState,
        params.openImmediately ? new Date().toISOString() : null,
        params.actor.id,
        params.note?.trim() || null,
      ],
    );
    const examId = ins.rows[0]!.id;

    // Auto-assign creator as chief_invigilator + offering lecturers + any explicit invigilators
    const lecRes = await tx.query<{ lecturer_id: string }>(
      `SELECT lecturer_id FROM offering_lecturers WHERE offering_id = $1`,
      [params.offeringId],
    );
    const invIds = new Set<string>([
      params.actor.id,
      ...lecRes.rows.map((r) => r.lecturer_id),
      ...(params.invigilatorIds ?? []),
    ]);

    for (const uid of invIds) {
      await tx.query(
        `INSERT INTO exam_invigilators (exam_session_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (exam_session_id, user_id) DO NOTHING`,
        [examId, uid, uid === params.actor.id ? "chief_invigilator" : "invigilator"],
      );
    }

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "exam_session.created",
      entityType: "exam_session",
      entityId: examId,
      after: {
        courseCode: off.course_code,
        examDate: params.examDate,
        examType: params.examType ?? "final",
        state: initialState,
      },
      ip: params.ip,
    });

    return examId;
  });

  const all = await listExamSessionsForUser(db, params.actor);
  return all.find((e) => e.id === createdId)!;
}

export async function listExamSessionsForUser(
  db: DatabaseClient,
  user: AuthenticatedUser,
): Promise<ExamSessionSummary[]> {
  const params: unknown[] = [];
  let where = "";

  if (user.role === "lecturer") {
    params.push(user.id);
    where = `WHERE EXISTS (
        SELECT 1 FROM exam_invigilators ei WHERE ei.exam_session_id = es.id AND ei.user_id = $1
      ) OR EXISTS (
        SELECT 1 FROM offering_lecturers ol WHERE ol.offering_id = es.offering_id AND ol.lecturer_id = $1
      )`;
  } else if (user.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, user.id);
    params.push(user.id, deptIds);
    where = `WHERE c.department_id = ANY($2::uuid[])
        OR EXISTS (SELECT 1 FROM exam_invigilators ei WHERE ei.exam_session_id = es.id AND ei.user_id = $1)`;
  } else if (user.role !== "admin" && user.role !== "auditor") {
    throw new DomainError("FORBIDDEN", "Insufficient permissions to view exam sessions.", 403);
  }

  const res = await db.query<ExamSessionSummary>(
    `SELECT es.id, es.offering_id,
            c.code AS course_code, c.title AS course_title, co.section,
            c.department_id, d.code AS department_code,
            es.venue_id, v.name AS venue_name, v.building AS venue_building,
            es.exam_date::text AS exam_date,
            es.scheduled_start::text AS scheduled_start,
            es.scheduled_end::text AS scheduled_end,
            es.exam_type, es.state,
            es.opened_at::text AS opened_at,
            es.closed_at::text AS closed_at,
            es.note,
            (SELECT COUNT(*)::int FROM exam_attendance_records ear
              WHERE ear.exam_session_id = es.id AND ear.decision = 'admitted') AS admitted_count,
            (SELECT COUNT(*)::int FROM exam_attendance_records ear
              WHERE ear.exam_session_id = es.id AND ear.decision = 'denied') AS denied_count,
            (SELECT COUNT(*)::int FROM registrations r
              WHERE r.offering_id = es.offering_id AND r.status = 'registered') AS registered_count
       FROM exam_sessions es
       JOIN course_offerings co ON co.id = es.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN departments d ON d.id = c.department_id
       JOIN venues v ON v.id = es.venue_id
       ${where}
      ORDER BY
        CASE es.state WHEN 'open' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,
        es.exam_date DESC, es.scheduled_start DESC
      LIMIT 60`,
    params,
  );

  return res.rows;
}

export async function updateExamSessionState(
  db: DatabaseClient,
  params: {
    examSessionId: string;
    nextState: "open" | "closed";
    actor: AuthenticatedUser;
    ip: string;
  },
) {
  const exam = await assertCanAccessExamSession(db, params.examSessionId, params.actor, {
    requireWrite: true,
  });

  if (exam.state === params.nextState) {
    return exam;
  }
  if (exam.state === "closed" && params.nextState === "open" && params.actor.role !== "admin") {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      "Closed exam sessions can only be reopened by Admin/Registrar.",
      409,
    );
  }

  await db.transaction(async (tx) => {
    await tx.query(
      params.nextState === "open"
        ? `UPDATE exam_sessions SET state = 'open', opened_at = COALESCE(opened_at, NOW()), updated_at = NOW() WHERE id = $1`
        : `UPDATE exam_sessions SET state = 'closed', closed_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [exam.id],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: params.nextState === "open" ? "exam_session.opened" : "exam_session.closed",
      entityType: "exam_session",
      entityId: exam.id,
      before: { state: exam.state },
      after: { state: params.nextState },
      ip: params.ip,
    });
  });

  return { ...exam, state: params.nextState };
}

/**
 * Invigilator Step 1: Scan student's printed QR Pass (TUP1....) or enter fallback matric no.
 * Returns full profile + passport photo + small amber warning badges + duplicate-entry check.
 */
export async function lookupStudentForExam(
  db: DatabaseClient,
  params: {
    examSessionId: string;
    rawTokenOrMatric: string;
    actor: AuthenticatedUser;
  },
): Promise<ExamStudentLookupResult> {
  const exam = await assertCanAccessExamSession(db, params.examSessionId, params.actor, {
    requireWrite: true,
  });

  if (exam.state !== "open") {
    throw new DomainError(
      "SESSION_CLOSED",
      `Exam session for ${exam.course_code} is currently "${exam.state}". Open the exam session before scanning students.`,
      409,
    );
  }

  const input = params.rawTokenOrMatric.trim();
  let studentId: string;
  let scannedPassVersion: number | null = null;

  if (input.startsWith("TUP1.")) {
    const verified = verifyExamPassToken(input);
    if (!verified.ok) {
      throw new DomainError("TOKEN_INVALID", verified.reason, 400);
    }
    studentId = verified.data.studentId;
    scannedPassVersion = verified.data.passVersion;
  } else {
    // Fallback manual lookup by matric number when printed paper QR is torn/unreadable
    const lookupRes = await db.query<{ id: string }>(
      `SELECT id FROM users
        WHERE UPPER(matric_or_staff_no) = UPPER($1)
          AND role IN ('student', 'course_rep')
        LIMIT 1`,
      [input],
    );
    if (!lookupRes.rows[0]) {
      throw new DomainError(
        "NOT_FOUND",
        `No student found matching "${input}". Scan a valid printed Exam QR Pass or verify the matric number.`,
        404,
      );
    }
    studentId = lookupRes.rows[0].id;
  }

  const cfg = await getRuntimeConfig(db);

  const [studentRes, regRes, lecStatsRes, existingRes] = await Promise.all([
    db.query<{
      id: string;
      matric_or_staff_no: string;
      name: string;
      email: string;
      level: number | null;
      department_code: string | null;
      department_name: string | null;
      pass_version: number | null;
      programme: string | null;
      phone: string | null;
      passport_photo_data: string | null;
    }>(
      `SELECT u.id, u.matric_or_staff_no, u.name, u.email, u.level,
              d.code AS department_code, d.name AS department_name,
              p.pass_version, p.programme, p.phone, p.passport_photo_data
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN student_exam_passes p ON p.student_id = u.id
        WHERE u.id = $1 AND u.role IN ('student', 'course_rep')`,
      [studentId],
    ),
    db.query<{ id: string }>(
      `SELECT id FROM registrations
        WHERE offering_id = $1 AND student_id = $2 AND status = 'registered'
        LIMIT 1`,
      [exam.offering_id, studentId],
    ),
    db.query<{
      held_sessions: number;
      present_count: number;
      late_count: number;
    }>(
      `SELECT
         COUNT(DISTINCT cs.id) FILTER (WHERE cs.state IN ('open', 'closed'))::int AS held_sessions,
         COUNT(DISTINCT ar.id) FILTER (WHERE ar.status = 'present' AND cs.state IN ('open', 'closed'))::int AS present_count,
         COUNT(DISTINCT ar.id) FILTER (WHERE ar.status = 'late' AND cs.state IN ('open', 'closed'))::int AS late_count
       FROM class_sessions cs
       LEFT JOIN attendance_records ar
         ON ar.class_session_id = cs.id AND ar.student_id = $2
      WHERE cs.offering_id = $1`,
      [exam.offering_id, studentId],
    ),
    db.query<{
      id: string;
      decision: ExamAdmissionDecision;
      admitted_at: string;
      invigilator_name: string;
      booklet_or_seat_no: string | null;
      override_reason: string | null;
    }>(
      `SELECT ear.id, ear.decision, ear.admitted_at::text AS admitted_at,
              inv.name AS invigilator_name, ear.booklet_or_seat_no, ear.override_reason
         FROM exam_attendance_records ear
         JOIN users inv ON inv.id = ear.invigilator_id
        WHERE ear.exam_session_id = $1 AND ear.student_id = $2
        LIMIT 1`,
      [exam.id, studentId],
    ),
  ]);

  const student = studentRes.rows[0];
  if (!student) {
    throw new DomainError("NOT_FOUND", "Student account not found.", 404);
  }

  const currentPassVersion = student.pass_version ?? 1;
  if (scannedPassVersion !== null && scannedPassVersion < currentPassVersion) {
    throw new DomainError(
      "PASS_REVOKED",
      `This printed QR pass (v${scannedPassVersion}) has been revoked and replaced by v${currentPassVersion}. Ask the student for their latest pass or verify via Registrar.`,
      403,
    );
  }

  const isRegistered = regRes.rows.length > 0;
  const stats = lecStatsRes.rows[0] ?? { held_sessions: 0, present_count: 0, late_count: 0 };
  const heldLectureSessions = Number(stats.held_sessions);
  const attendedLectureSessions =
    Number(stats.present_count) + (cfg.LATE_COUNTS_FULLY ? Number(stats.late_count) : 0);

  const lectureAttendancePct =
    heldLectureSessions > 0
      ? calculateAttendanceMetrics({
          presentCount: Number(stats.present_count),
          lateCount: Number(stats.late_count),
          heldSessions: heldLectureSessions,
          lateCountsFully: cfg.LATE_COUNTS_FULLY,
          eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
          earlyWarningThresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
        }).attendancePct
      : null;

  const belowEligibility =
    lectureAttendancePct !== null && lectureAttendancePct < cfg.ELIGIBILITY_THRESHOLD_PCT;

  const warnings: ExamLookupWarning[] = [];
  if (!isRegistered) {
    warnings.push({
      code: "unregistered",
      label: `Not registered for ${exam.course_code}`,
    });
  }
  if (belowEligibility && lectureAttendancePct !== null) {
    warnings.push({
      code: "below_eligibility",
      label: `Lecture attendance ${lectureAttendancePct}% (<${cfg.ELIGIBILITY_THRESHOLD_PCT}%)`,
    });
  }
  if (!student.passport_photo_data) {
    warnings.push({
      code: "no_passport_photo",
      label: "No onboarding passport photo — verify physical ID card",
    });
  }

  const existing = existingRes.rows[0];

  return {
    examSession: {
      id: exam.id,
      courseCode: exam.course_code,
      courseTitle: exam.course_title,
      section: exam.section,
      venueName: exam.venue_name,
      examType: exam.exam_type,
      examDate: exam.exam_date,
      state: exam.state,
    },
    student: {
      id: student.id,
      matricNo: student.matric_or_staff_no,
      name: student.name,
      email: student.email,
      departmentCode: student.department_code,
      departmentName: student.department_name,
      level: student.level,
      programme: student.programme,
      phone: student.phone,
      passportPhotoData: student.passport_photo_data,
      onboarded: student.pass_version !== null,
      passVersion: currentPassVersion,
    },
    verification: {
      isRegistered,
      heldLectureSessions,
      attendedLectureSessions,
      lectureAttendancePct,
      eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
      belowEligibility,
      warnings,
    },
    existingRecord: existing
      ? {
          id: existing.id,
          decision: existing.decision,
          admittedAt: existing.admitted_at,
          invigilatorName: existing.invigilator_name,
          bookletOrSeatNo: existing.booklet_or_seat_no,
          overrideReason: existing.override_reason,
        }
      : null,
  };
}

/**
 * Invigilator Step 2: Examiner clicks Accept (or Deny) after confirming physical ID & passport photo.
 * Records the student's entire snapshot in exam_attendance_records + immutable audit_log.
 */
export async function recordExamAdmission(
  db: DatabaseClient,
  params: {
    examSessionId: string;
    studentId: string;
    decision: ExamAdmissionDecision;
    bookletOrSeatNo?: string;
    overrideReason?: string;
    actor: AuthenticatedUser;
    ip: string;
  },
) {
  // Reuse lookup to confirm authorization, open state, live eligibility, and full student details
  const studentLookupRes = await db.query<{ matric_or_staff_no: string }>(
    `SELECT matric_or_staff_no FROM users WHERE id = $1`,
    [params.studentId],
  );
  const matric = studentLookupRes.rows[0]?.matric_or_staff_no;
  if (!matric) {
    throw new DomainError("NOT_FOUND", "Student account not found.", 404);
  }

  const lookup = await lookupStudentForExam(db, {
    examSessionId: params.examSessionId,
    rawTokenOrMatric: matric,
    actor: params.actor,
  });

  if (lookup.existingRecord) {
    throw new DomainError(
      "ALREADY_ADMITTED",
      `${lookup.student.name} (${lookup.student.matricNo}) was already recorded as ${lookup.existingRecord.decision.toUpperCase()} by ${lookup.existingRecord.invigilatorName}.`,
      409,
      { existingRecord: lookup.existingRecord },
    );
  }

  const flags: string[] = [];
  if (!lookup.verification.isRegistered) flags.push("unregistered_exam_candidate");
  if (lookup.verification.belowEligibility) flags.push("below_eligibility_override");
  if (!lookup.student.passportPhotoData) flags.push("no_passport_photo");
  if (params.overrideReason?.trim()) flags.push("examiner_override_note");

  const snapshot = {
    matricNo: lookup.student.matricNo,
    name: lookup.student.name,
    email: lookup.student.email,
    departmentCode: lookup.student.departmentCode,
    departmentName: lookup.student.departmentName,
    level: lookup.student.level,
    programme: lookup.student.programme,
    phone: lookup.student.phone,
    passVersion: lookup.student.passVersion,
    hasPassportPhoto: Boolean(lookup.student.passportPhotoData),
    courseCode: lookup.examSession.courseCode,
    courseTitle: lookup.examSession.courseTitle,
    venueName: lookup.examSession.venueName,
    examType: lookup.examSession.examType,
    examDate: lookup.examSession.examDate,
    invigilatorName: params.actor.name,
    invigilatorStaffNo: params.actor.matricOrStaffNo,
  };

  return db.transaction(async (tx) => {
    const ins = await tx.query<{
      id: string;
      decision: ExamAdmissionDecision;
      admitted_at: string;
      booklet_or_seat_no: string | null;
      override_reason: string | null;
      flags: string[];
    }>(
      `INSERT INTO exam_attendance_records (
         exam_session_id, student_id, decision, admitted_at, invigilator_id,
         booklet_or_seat_no, is_registered, lecture_attendance_pct,
         eligibility_threshold_pct, override_reason, flags, student_snapshot
       )
       VALUES ($1, $2, $3, NOW(), $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
       RETURNING id, decision, admitted_at::text AS admitted_at,
                 booklet_or_seat_no, override_reason, flags`,
      [
        params.examSessionId,
        params.studentId,
        params.decision,
        params.actor.id,
        params.bookletOrSeatNo?.trim() || null,
        lookup.verification.isRegistered,
        lookup.verification.lectureAttendancePct,
        lookup.verification.eligibilityThresholdPct,
        params.overrideReason?.trim() || null,
        flags,
        JSON.stringify(snapshot),
      ],
    );
    const created = ins.rows[0]!;

    const countRes = await tx.query<{ admitted: number; denied: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE decision = 'admitted')::int AS admitted,
         COUNT(*) FILTER (WHERE decision = 'denied')::int AS denied
       FROM exam_attendance_records
      WHERE exam_session_id = $1`,
      [params.examSessionId],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: params.decision === "admitted" ? "exam.student_admitted" : "exam.student_denied",
      entityType: "exam_attendance_record",
      entityId: created.id,
      after: {
        exam_session_id: params.examSessionId,
        student_id: params.studentId,
        matric_no: lookup.student.matricNo,
        decision: params.decision,
        booklet_or_seat_no: created.booklet_or_seat_no,
        is_registered: lookup.verification.isRegistered,
        lecture_attendance_pct: lookup.verification.lectureAttendancePct,
        override_reason: created.override_reason,
        flags,
      },
      ip: params.ip,
    });

    return {
      record: {
        ...created,
        student: lookup.student,
      },
      counts: {
        admitted: Number(countRes.rows[0]?.admitted ?? 0),
        denied: Number(countRes.rows[0]?.denied ?? 0),
      },
      message:
        params.decision === "admitted"
          ? `${lookup.student.name} (${lookup.student.matricNo}) admitted into ${lookup.examSession.courseCode} exam.`
          : `${lookup.student.name} (${lookup.student.matricNo}) denied entry for ${lookup.examSession.courseCode} exam.`,
    };
  });
}

export interface ExamRegisterEntry {
  id: string;
  student_id: string;
  matric_no: string;
  student_name: string;
  email: string;
  department_code: string | null;
  level: number | null;
  programme: string | null;
  phone: string | null;
  decision: ExamAdmissionDecision;
  admitted_at: string;
  invigilator_name: string;
  invigilator_staff_no: string;
  booklet_or_seat_no: string | null;
  is_registered: boolean;
  lecture_attendance_pct: number | null;
  override_reason: string | null;
  flags: string[];
  student_snapshot: Record<string, unknown>;
}

export async function getExamAttendanceRegister(
  db: DatabaseClient,
  params: {
    examSessionId: string;
    actor: AuthenticatedUser;
  },
) {
  const exam = await assertCanAccessExamSession(db, params.examSessionId, params.actor);

  const [recordsRes, regCountRes] = await Promise.all([
    db.query<ExamRegisterEntry>(
      `SELECT ear.id, ear.student_id,
              u.matric_or_staff_no AS matric_no, u.name AS student_name, u.email,
              d.code AS department_code, u.level,
              p.programme, p.phone,
              ear.decision, ear.admitted_at::text AS admitted_at,
              inv.name AS invigilator_name, inv.matric_or_staff_no AS invigilator_staff_no,
              ear.booklet_or_seat_no, ear.is_registered,
              ear.lecture_attendance_pct, ear.override_reason,
              ear.flags, ear.student_snapshot
         FROM exam_attendance_records ear
         JOIN users u ON u.id = ear.student_id
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN student_exam_passes p ON p.student_id = ear.student_id
         JOIN users inv ON inv.id = ear.invigilator_id
        WHERE ear.exam_session_id = $1
        ORDER BY ear.admitted_at ASC`,
      [exam.id],
    ),
    db.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM registrations WHERE offering_id = $1 AND status = 'registered'`,
      [exam.offering_id],
    ),
  ]);

  const rows = recordsRes.rows;
  return {
    examSession: exam,
    counts: {
      totalRegistered: Number(regCountRes.rows[0]?.c ?? 0),
      admitted: rows.filter((r) => r.decision === "admitted").length,
      denied: rows.filter((r) => r.decision === "denied").length,
      unregisteredAdmitted: rows.filter((r) => r.decision === "admitted" && !r.is_registered).length,
      withOverrides: rows.filter((r) => Boolean(r.override_reason)).length,
    },
    records: rows,
  };
}

export function exportExamRegisterCsv(register: {
  examSession: { course_code: string; exam_date: string; venue_name: string; exam_type: string };
  records: ExamRegisterEntry[];
}): string {
  const headers = [
    "Course Code",
    "Exam Type",
    "Exam Date",
    "Venue",
    "Matric No",
    "Student Name",
    "Email",
    "Department",
    "Level",
    "Programme",
    "Phone",
    "Decision",
    "Admitted At (UTC)",
    "Booklet / Seat No",
    "Course Registered",
    "Lecture Attendance %",
    "Examiner / Invigilator",
    "Override Reason / Note",
    "Flags",
  ];

  const rows = register.records.map((r) => [
    register.examSession.course_code,
    register.examSession.exam_type,
    register.examSession.exam_date,
    register.examSession.venue_name,
    r.matric_no,
    r.student_name,
    r.email,
    r.department_code ?? "",
    r.level ?? "",
    r.programme ?? "",
    r.phone ?? "",
    r.decision,
    r.admitted_at,
    r.booklet_or_seat_no ?? "",
    r.is_registered ? "Yes" : "No",
    r.lecture_attendance_pct !== null ? `${r.lecture_attendance_pct}%` : "N/A",
    `${r.invigilator_name} (${r.invigilator_staff_no})`,
    r.override_reason ?? "",
    r.flags.join("; "),
  ]);

  return buildCsvDocument(headers, rows);
}
