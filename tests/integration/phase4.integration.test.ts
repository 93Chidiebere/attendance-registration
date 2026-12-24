import path from "path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { getDb, resetDbSingleton } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, generateCsrfToken } from "@/lib/auth/csrf";
import type { AuthenticatedUser, UserRole } from "@/lib/auth/types";
import { generateSessionsForDateRange, openClassSession } from "@/lib/sessions/service";
import { setRuntimeConfigSetting } from "@/lib/config/service";
import { institutionLocalToUtc } from "@/lib/sessions/state-machine";
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { submitAttendanceAttempt, validateScanToken } from "@/lib/attendance/service";

import { POST as scanValidatePost } from "@/app/api/scan/validate/route";
import { POST as scanSubmitPost } from "@/app/api/scan/submit/route";
import { GET as sessionAttendanceGet } from "@/app/api/sessions/[id]/attendance/route";
import { GET as meAttendanceGet } from "@/app/api/me/attendance/route";

function makeAuthedRequest(
  url: string,
  user: AuthenticatedUser,
  init?: { method?: string; body?: unknown; ip?: string },
): NextRequest {
  const sessionToken = createSessionToken(user);
  const csrfToken = generateCsrfToken();
  const headers: Record<string, string> = {
    cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    "x-forwarded-for": init?.ip ?? "10.20.3.50",
  };
  if (init?.method && init.method !== "GET") {
    headers[CSRF_HEADER_NAME] = csrfToken;
  }
  if (init?.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  return new NextRequest(url, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

describe("Phase 4 Student Scan Flow, Idempotency & Abuse Integration Tests", () => {
  let cscLecturer: AuthenticatedUser;
  let busLecturer: AuthenticatedUser;
  let csc300Student1: AuthenticatedUser; // Adaeze Okafor (registered for CSC301)
  let csc300Student2: AuthenticatedUser; // Another registered CSC301 student
  let csc300Student3: AuthenticatedUser; // Third registered CSC301 student
  let unregisteredBusStudent: AuthenticatedUser; // Tunde Adeyemi (BUS 200L, NOT in CSC301)
  let csc301SessionId: string;
  const openTimeUtc = institutionLocalToUtc("2026-10-07", "09:00");

  async function loadUser(idNo: string): Promise<AuthenticatedUser> {
    const db = getDb();
    const res = await db.query<{
      id: string;
      matric_or_staff_no: string;
      email: string;
      name: string;
      role: UserRole;
      status: "active" | "inactive" | "suspended";
      level: number | null;
      portal_ref: string | null;
    }>("SELECT * FROM users WHERE matric_or_staff_no = $1", [idNo]);
    const r = res.rows[0]!;
    return {
      id: r.id,
      matricOrStaffNo: r.matric_or_staff_no,
      email: r.email,
      name: r.name,
      role: r.role,
      status: r.status,
      level: r.level,
      portalRef: r.portal_ref,
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.DATABASE_URL || "pglite://memory";
    process.env.SESSION_SECRET =
      process.env.SESSION_SECRET || "integration-test-secret-32-chars-minimum-1234";
    process.env.AUTH_PROVIDER = "mock";
    process.env.APP_URL = "http://localhost:3000";

    await resetDbSingleton();
    const db = getDb();
    await runMigrations(db);
    // Phase 4 tests the pre-face scan flow in isolation
    await setRuntimeConfigSetting(db, { key: "FACE_VERIFICATION_ENABLED", value: false });

    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    await importFromPortalAdapter(db, adapter, { actorId: null, ip: "127.0.0.1" });

    cscLecturer = await loadUser("TU/STAFF/CSC/014");
    busLecturer = await loadUser("TU/STAFF/BUS/012");
    csc300Student1 = await loadUser("TU/2023/CSC/0042");
    unregisteredBusStudent = await loadUser("TU/2024/BUS/0118");

    const otherCsc300 = await db.query<{ matric_or_staff_no: string }>(
      `SELECT u.matric_or_staff_no
         FROM registrations r
         JOIN users u ON u.id = r.student_id
         JOIN course_offerings co ON co.id = r.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301' AND u.matric_or_staff_no <> 'TU/2023/CSC/0042'
        ORDER BY u.matric_or_staff_no ASC
        LIMIT 2`,
    );
    csc300Student2 = await loadUser(otherCsc300.rows[0]!.matric_or_staff_no);
    csc300Student3 = await loadUser(otherCsc300.rows[1]!.matric_or_staff_no);

    await generateSessionsForDateRange(db, {
      fromDate: "2026-10-05",
      toDate: "2026-10-09",
    });

    csc301SessionId = (
      await db.query<{ id: string }>(
        `SELECT cs.id FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC301' AND cs.session_date = '2026-10-07'`,
      )
    ).rows[0]!.id;

    await openClassSession(db, {
      sessionId: csc301SessionId,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now: openTimeUtc,
    });
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("completes end-to-end validate -> submit -> Present, updates live lecturer attendance & student %", async () => {
    const db = getDb();
    const now = new Date(); // live route uses server clock, so also open a fresh now-aligned session OR update opened_at to now for API route test
    await db.query("UPDATE class_sessions SET opened_at = $2 WHERE id = $1", [
      csc301SessionId,
      now.toISOString(),
    ]);

    const qrSnap = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: cscLecturer,
      nowMs: now.getTime(),
    });

    // 1. POST /api/scan/validate
    const valRes = await scanValidatePost(
      makeAuthedRequest("http://localhost:3000/api/scan/validate", csc300Student1, {
        method: "POST",
        ip: "10.20.3.51",
        body: { token: qrSnap.token, device_id: "phone-adaeze-0001" },
      }),
    );
    expect(valRes.status).toBe(200);
    const valBody = await valRes.json();
    expect(valBody.alreadyMarked).toBe(false);
    expect(valBody.ticketId).toBeTruthy();
    expect(valBody.session.courseCode).toBe("CSC301");

    // 2. POST /api/scan/submit with idempotency_key
    const subRes = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", csc300Student1, {
        method: "POST",
        ip: "10.20.3.51",
        body: {
          ticket_id: valBody.ticketId,
          device_id: "phone-adaeze-0001",
          idempotency_key: "idem-adaeze-req-1",
        },
      }),
    );
    expect(subRes.status).toBe(201);
    const subBody = await subRes.json();
    expect(subBody.idempotent).toBe(false);
    expect(subBody.record.status).toBe("present");

    // 3. Safe network retry with SAME ticket + SAME idempotency_key returns 200 idempotent
    const retryRes = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", csc300Student1, {
        method: "POST",
        ip: "10.20.3.51",
        body: {
          ticket_id: valBody.ticketId,
          device_id: "phone-adaeze-0001",
          idempotency_key: "idem-adaeze-req-1",
        },
      }),
    );
    expect(retryRes.status).toBe(200);
    const retryBody = await retryRes.json();
    expect(retryBody.idempotent).toBe(true);
    expect(retryBody.record.id).toBe(subBody.record.id);

    // 4. Duplicate scan by same student returns alreadyMarked=true (one record per student per session)
    const dupValRes = await scanValidatePost(
      makeAuthedRequest("http://localhost:3000/api/scan/validate", csc300Student1, {
        method: "POST",
        ip: "10.20.3.51",
        body: { token: qrSnap.token, device_id: "phone-adaeze-0001" },
      }),
    );
    expect(dupValRes.status).toBe(200);
    const dupValBody = await dupValRes.json();
    expect(dupValBody.alreadyMarked).toBe(true);
    expect(dupValBody.existingRecord.id).toBe(subBody.record.id);

    // 5. Lecturer live attendance endpoint & Phase 3 QR snapshot both reflect checkedInCount=1
    const attRes = await sessionAttendanceGet(
      makeAuthedRequest(
        `http://localhost:3000/api/sessions/${csc301SessionId}/attendance`,
        cscLecturer,
      ),
      { params: Promise.resolve({ id: csc301SessionId }) },
    );
    expect(attRes.status).toBe(200);
    const attBody = await attRes.json();
    expect(attBody.counts.present).toBe(1);
    expect(attBody.counts.totalCheckedIn).toBe(1);

    const qrSnapAfter = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: cscLecturer,
    });
    expect(qrSnapAfter.checkedInCount).toBe(1);

    // Cross-lecturer cannot read CSC301 live attendance -> 403
    const crossAttRes = await sessionAttendanceGet(
      makeAuthedRequest(
        `http://localhost:3000/api/sessions/${csc301SessionId}/attendance`,
        busLecturer,
      ),
      { params: Promise.resolve({ id: csc301SessionId }) },
    );
    expect(crossAttRes.status).toBe(403);

    // 6. Student /api/me/attendance returns 100% for CSC301
    const meAttRes = await meAttendanceGet(
      makeAuthedRequest("http://localhost:3000/api/me/attendance", csc300Student1),
    );
    expect(meAttRes.status).toBe(200);
    const meAtt = await meAttRes.json();
    const csc301Course = meAtt.courses.find(
      (c: { courseCode: string }) => c.courseCode === "CSC301",
    );
    expect(csc301Course.presentCount).toBe(1);
    expect(csc301Course.attendancePct).toBe(100);
    expect(csc301Course.eligible).toBe(true);
  });

  it("marks Late after ON_TIME_WINDOW_MIN and rejects scans after SCAN_WINDOW_MIN", async () => {
    const db = getDb();
    // Set opened_at back to fixed openTimeUtc for deterministic timing assertions
    await db.query("UPDATE class_sessions SET opened_at = $2 WHERE id = $1", [
      csc301SessionId,
      openTimeUtc.toISOString(),
    ]);

    // 20 minutes after open -> Late
    const at20Min = new Date(openTimeUtc.getTime() + 20 * 60_000);
    const qr20 = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: cscLecturer,
      nowMs: at20Min.getTime(),
    });

    const valLate = await validateScanToken(db, {
      token: qr20.token,
      student: csc300Student2,
      rawDeviceId: "phone-student-2",
      ip: "10.20.3.52",
      now: at20Min,
    });
    expect(valLate.ticketId).toBeTruthy();

    const subLate = await submitAttendanceAttempt(db, {
      ticketId: valLate.ticketId!,
      student: csc300Student2,
      rawDeviceId: "phone-student-2",
      ip: "10.20.3.52",
      userAgent: "Android Chrome",
      now: new Date(at20Min.getTime() + 5_000),
    });
    expect(subLate.record.status).toBe("late");

    // 50 minutes after open (> SCAN_WINDOW_MIN=45) -> SCAN_WINDOW_CLOSED
    const at50Min = new Date(openTimeUtc.getTime() + 50 * 60_000);
    const qr50 = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: cscLecturer,
      nowMs: at50Min.getTime(),
    });
    await expect(
      validateScanToken(db, {
        token: qr50.token,
        student: csc300Student3,
        rawDeviceId: "phone-student-3",
        ip: "10.20.3.53",
        now: at50Min,
      }),
    ).rejects.toMatchObject({ code: "SCAN_WINDOW_CLOSED" });
  });

  it("blocks abuse: reused ticket, shared ticket across student/device/IP, expired token, and unregistered student", async () => {
    const db = getDb();
    const at5Min = new Date(openTimeUtc.getTime() + 5 * 60_000);
    const qr5 = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: cscLecturer,
      nowMs: at5Min.getTime(),
    });

    // 1. Strict mode (ALLOW_UNREGISTERED_ATTENDANCE = false) blocks unregistered student -> 403 NOT_REGISTERED
    await setRuntimeConfigSetting(db, { key: "ALLOW_UNREGISTERED_ATTENDANCE", value: false });
    await expect(
      validateScanToken(db, {
        token: qr5.token,
        student: unregisteredBusStudent,
        rawDeviceId: "phone-bus-student",
        ip: "10.20.3.99",
        now: at5Min,
      }),
    ).rejects.toMatchObject({ code: "NOT_REGISTERED", status: 403 });

    // Restore default silent capture mode (ALLOW_UNREGISTERED_ATTENDANCE = true) and verify
    // unregistered student is admitted silently while tagged 'unregistered_attendee' in PostgreSQL.
    await setRuntimeConfigSetting(db, { key: "ALLOW_UNREGISTERED_ATTENDANCE", value: true });
    const unregVal = await validateScanToken(db, {
      token: qr5.token,
      student: unregisteredBusStudent,
      rawDeviceId: "phone-bus-student",
      ip: "10.20.3.99",
      now: at5Min,
    });
    expect(unregVal.ticketId).toBeTruthy();

    const unregSub = await submitAttendanceAttempt(db, {
      ticketId: unregVal.ticketId!,
      student: unregisteredBusStudent,
      rawDeviceId: "phone-bus-student",
      ip: "10.20.3.99",
      userAgent: "Android Chrome",
      now: new Date(at5Min.getTime() + 1_500),
    });
    expect(unregSub.record.status).toBe("present");
    // Student-facing payload must NOT reveal 'unregistered_attendee'
    expect(unregSub.record.flags).not.toContain("unregistered_attendee");
    expect(unregSub.message.toLowerCase()).not.toContain("unregistered");

    // Database and staff view MUST record 'unregistered_attendee' silently
    const dbUnregRes = await db.query<{ flags: string[] }>(
      `SELECT flags FROM attendance_records WHERE id = $1`,
      [unregSub.record.id],
    );
    expect(dbUnregRes.rows[0]!.flags).toContain("unregistered_attendee");

    const staffRosterRes = await sessionAttendanceGet(
      makeAuthedRequest(
        `http://localhost:3000/api/sessions/${csc301SessionId}/attendance`,
        cscLecturer,
      ),
      { params: Promise.resolve({ id: csc301SessionId }) },
    );
    const staffRoster = await staffRosterRes.json();
    expect(staffRoster.counts.unregisteredAttendees).toBeGreaterThanOrEqual(1);

    // 2. Expired QR token (+40s later) -> TOKEN_EXPIRED
    await expect(
      validateScanToken(db, {
        token: qr5.token,
        student: csc300Student3,
        rawDeviceId: "phone-student-3",
        ip: "10.20.3.53",
        now: new Date(at5Min.getTime() + 40_000),
      }),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });

    // 3. Mint valid ticket for student 3
    const val3 = await validateScanToken(db, {
      token: qr5.token,
      student: csc300Student3,
      rawDeviceId: "phone-student-3",
      ip: "10.20.3.53",
      now: at5Min,
    });
    const ticketId = val3.ticketId!;

    // 3a. Forwarding ticket to another student -> TICKET_BINDING_MISMATCH
    await expect(
      submitAttendanceAttempt(db, {
        ticketId,
        student: unregisteredBusStudent,
        rawDeviceId: "phone-student-3",
        ip: "10.20.3.53",
        userAgent: null,
        now: new Date(at5Min.getTime() + 2_000),
      }),
    ).rejects.toMatchObject({ code: "TICKET_BINDING_MISMATCH", status: 403 });

    // 3b. Different device -> TICKET_BINDING_MISMATCH
    await expect(
      submitAttendanceAttempt(db, {
        ticketId,
        student: csc300Student3,
        rawDeviceId: "stolen-other-phone",
        ip: "10.20.3.53",
        userAgent: null,
        now: new Date(at5Min.getTime() + 2_000),
      }),
    ).rejects.toMatchObject({ code: "TICKET_BINDING_MISMATCH", status: 403 });

    // 3c. Different IP -> TICKET_BINDING_MISMATCH
    await expect(
      submitAttendanceAttempt(db, {
        ticketId,
        student: csc300Student3,
        rawDeviceId: "phone-student-3",
        ip: "197.210.55.12",
        userAgent: null,
        now: new Date(at5Min.getTime() + 2_000),
      }),
    ).rejects.toMatchObject({ code: "TICKET_BINDING_MISMATCH", status: 403 });

    // 3d. Expired ticket (+130s > 120s TTL) -> TICKET_EXPIRED
    await expect(
      submitAttendanceAttempt(db, {
        ticketId,
        student: csc300Student3,
        rawDeviceId: "phone-student-3",
        ip: "10.20.3.53",
        userAgent: null,
        now: new Date(at5Min.getTime() + 130_000),
      }),
    ).rejects.toMatchObject({ code: "TICKET_EXPIRED" });

    // 3e. Valid submit consumes ticket; replaying it without matching idempotencyKey -> TICKET_REUSED
    const ok3 = await submitAttendanceAttempt(db, {
      ticketId,
      student: csc300Student3,
      rawDeviceId: "phone-student-3",
      ip: "10.20.3.53",
      userAgent: "iOS Safari",
      now: new Date(at5Min.getTime() + 3_000),
    });
    expect(ok3.record.status).toBe("present");

    await expect(
      submitAttendanceAttempt(db, {
        ticketId,
        student: csc300Student3,
        rawDeviceId: "phone-student-3",
        ip: "10.20.3.53",
        userAgent: "iOS Safari",
        now: new Date(at5Min.getTime() + 4_000),
      }),
    ).rejects.toMatchObject({ code: "TICKET_REUSED", status: 409 });
  });
});
