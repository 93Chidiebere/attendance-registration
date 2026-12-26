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

import { GET as examPassGet, POST as examPassPost } from "@/app/api/student/exam-pass/route";
import { POST as reissuePost } from "@/app/api/admin/exam-passes/[studentId]/reissue/route";
import { POST as examsPost } from "@/app/api/exams/route";
import { POST as examLookupPost } from "@/app/api/exams/[id]/lookup/route";
import { POST as examAdmitPost } from "@/app/api/exams/[id]/admit/route";
import { GET as examRegisterGet } from "@/app/api/exams/[id]/register/route";

function makeReq(
  url: string,
  user: AuthenticatedUser,
  init?: { method?: string; body?: unknown },
): NextRequest {
  const sessionToken = createSessionToken(user);
  const csrfToken = generateCsrfToken();
  const headers: Record<string, string> = {
    cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    "x-forwarded-for": "10.20.4.20",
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

// Tiny valid 1x1 JPEG data URL for testing passport photo storage
const SAMPLE_PASSPORT_DATA_URL =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

describe("Examination Attendance Integration Tests (Onboarding QR Pass & Examiner Verification)", () => {
  let adminUser: AuthenticatedUser;
  let auditorUser: AuthenticatedUser;
  let cscLecturer: AuthenticatedUser;
  let cscStudent: AuthenticatedUser; // Adaeze Okafor (registered in CSC301)
  let unregBusStudent: AuthenticatedUser; // Tunde Adeyemi (not registered in CSC301)
  let csc301OfferingId: string;
  let venueId: string;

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
      process.env.SESSION_SECRET || "exam-integration-test-secret-32-chars-minimum-1234";
    process.env.AUTH_PROVIDER = "mock";
    process.env.APP_URL = "https://trinityattendance.online";

    await resetDbSingleton();
    const db = getDb();
    await runMigrations(db);

    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    await importFromPortalAdapter(db, adapter, { actorId: null, ip: "127.0.0.1" });

    adminUser = await loadUser("TU/STAFF/REG/001");
    auditorUser = await loadUser("TU/STAFF/AUD/001");
    cscLecturer = await loadUser("TU/STAFF/CSC/014");
    cscStudent = await loadUser("TU/2023/CSC/0042");
    unregBusStudent = await loadUser("TU/2024/BUS/0118");

    const offRes = await db.query<{ id: string }>(
      `SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'CSC301' LIMIT 1`,
    );
    csc301OfferingId = offRes.rows[0]!.id;

    const venRes = await db.query<{ id: string }>(`SELECT id FROM venues LIMIT 1`);
    venueId = venRes.rows[0]!.id;
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("completes student self-onboarding, examiner QR scan, amber override admission, duplicate alert, pass revocation & CSV export", async () => {
    const db = getDb();

    // 1. Student self-onboards with passport photo -> immediately gets printable signed TUP1 QR pass
    const onboardRes = await examPassPost(
      makeReq("https://trinityattendance.online/api/student/exam-pass", cscStudent, {
        method: "POST",
        body: {
          programme: "B.Sc. Computer Science",
          phone: "08031234567",
          passport_photo_data: SAMPLE_PASSPORT_DATA_URL,
        },
      }),
    );
    expect(onboardRes.status).toBe(200);
    const adaezePass = await onboardRes.json();
    expect(adaezePass.onboarded).toBe(true);
    expect(adaezePass.passVersion).toBe(1);
    expect(adaezePass.qrPassToken.startsWith("TUP1.")).toBe(true);
    expect(adaezePass.passportPhotoData).toBe(SAMPLE_PASSPORT_DATA_URL);

    // 2. Lecturer creates and opens a CSC301 Final Exam session
    const createRes = await examsPost(
      makeReq("https://trinityattendance.online/api/exams", cscLecturer, {
        method: "POST",
        body: {
          offering_id: csc301OfferingId,
          venue_id: venueId,
          exam_date: "2026-12-26",
          start_time: "09:00",
          end_time: "12:00",
          exam_type: "final",
          open_immediately: true,
        },
      }),
    );
    expect(createRes.status).toBe(201);
    const { exam } = await createRes.json();
    expect(exam.state).toBe("open");

    // 3. Examiner scans Adaeze's printed QR pass -> sees full profile + passport photo + registered
    const lookupRes = await examLookupPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/lookup`, cscLecturer, {
        method: "POST",
        body: { token_or_matric: adaezePass.qrPassToken },
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(lookupRes.status).toBe(200);
    const lookupBody = await lookupRes.json();
    expect(lookupBody.student.matricNo).toBe("TU/2023/CSC/0042");
    expect(lookupBody.student.passportPhotoData).toBe(SAMPLE_PASSPORT_DATA_URL);
    expect(lookupBody.student.programme).toBe("B.Sc. Computer Science");
    expect(lookupBody.verification.isRegistered).toBe(true);
    expect(lookupBody.verification.warnings).toEqual([]);
    expect(lookupBody.existingRecord).toBeNull();

    // 4. Examiner clicks Accept & Admit with Booklet # -> saved with full student_snapshot + audit_log
    const admitRes = await examAdmitPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/admit`, cscLecturer, {
        method: "POST",
        body: {
          student_id: cscStudent.id,
          decision: "admitted",
          booklet_or_seat_no: "BK-1042",
        },
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(admitRes.status).toBe(201);
    const admitBody = await admitRes.json();
    expect(admitBody.counts.admitted).toBe(1);
    expect(admitBody.record.booklet_or_seat_no).toBe("BK-1042");

    // Verify full student_snapshot stored in PostgreSQL
    const snapRes = await db.query<{ student_snapshot: Record<string, unknown> }>(
      `SELECT student_snapshot FROM exam_attendance_records WHERE id = $1`,
      [admitBody.record.id],
    );
    expect(snapRes.rows[0]!.student_snapshot.matricNo).toBe("TU/2023/CSC/0042");
    expect(snapRes.rows[0]!.student_snapshot.programme).toBe("B.Sc. Computer Science");
    expect(snapRes.rows[0]!.student_snapshot.phone).toBe("08031234567");

    // 5. Duplicate scan with photocopied QR pass -> lookup flags existingRecord & second admit returns 409 ALREADY_ADMITTED
    const dupLookup = await examLookupPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/lookup`, cscLecturer, {
        method: "POST",
        body: { token_or_matric: adaezePass.qrPassToken },
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    const dupLookupBody = await dupLookup.json();
    expect(dupLookupBody.existingRecord).toBeTruthy();
    expect(dupLookupBody.existingRecord.decision).toBe("admitted");

    const dupAdmit = await examAdmitPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/admit`, cscLecturer, {
        method: "POST",
        body: { student_id: cscStudent.id, decision: "admitted" },
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(dupAdmit.status).toBe(409);
    expect((await dupAdmit.json()).error.code).toBe("ALREADY_ADMITTED");

    // 6. Unregistered student without passport photo -> lookup shows amber warnings, examiner CAN Accept with override reason
    const tundePassRes = await examPassGet(
      makeReq("https://trinityattendance.online/api/student/exam-pass", unregBusStudent),
    );
    const tundePass = await tundePassRes.json();

    const tundeLookupRes = await examLookupPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/lookup`, cscLecturer, {
        method: "POST",
        body: { token_or_matric: tundePass.qrPassToken },
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(tundeLookupRes.status).toBe(200);
    const tundeLookup = await tundeLookupRes.json();
    expect(tundeLookup.verification.isRegistered).toBe(false);
    const warningCodes = tundeLookup.verification.warnings.map((w: { code: string }) => w.code);
    expect(warningCodes).toContain("unregistered");
    expect(warningCodes).toContain("no_passport_photo");

    const tundeAdmitRes = await examAdmitPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/admit`, cscLecturer, {
        method: "POST",
        body: {
          student_id: unregBusStudent.id,
          decision: "admitted",
          override_reason: "Signed HOD carryover clearance slip presented",
        },
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(tundeAdmitRes.status).toBe(201);
    const tundeAdmit = await tundeAdmitRes.json();
    expect(tundeAdmit.counts.admitted).toBe(2);
    expect(tundeAdmit.record.override_reason).toBe("Signed HOD carryover clearance slip presented");

    // 7. Pass revocation: Admin reissues Adaeze's lost pass -> old v1 QR is rejected with 403 PASS_REVOKED
    const reissueRes = await reissuePost(
      makeReq(
        `https://trinityattendance.online/api/admin/exam-passes/${cscStudent.id}/reissue`,
        adminUser,
        { method: "POST", body: { reissue_pass: true, photo_locked: true } },
      ),
      { params: Promise.resolve({ studentId: cscStudent.id }) },
    );
    expect(reissueRes.status).toBe(200);
    const reissued = await reissueRes.json();
    expect(reissued.passVersion).toBe(2);

    const revokedLookup = await examLookupPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/lookup`, cscLecturer, {
        method: "POST",
        body: { token_or_matric: adaezePass.qrPassToken }, // old v1 token
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(revokedLookup.status).toBe(403);
    expect((await revokedLookup.json()).error.code).toBe("PASS_REVOKED");

    // 8. Official CSV export + Auditor read-only RBAC
    const auditorAdmit = await examAdmitPost(
      makeReq(`https://trinityattendance.online/api/exams/${exam.id}/admit`, auditorUser, {
        method: "POST",
        body: { student_id: cscStudent.id, decision: "admitted" },
      }),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(auditorAdmit.status).toBe(403);

    const csvRes = await examRegisterGet(
      makeReq(
        `https://trinityattendance.online/api/exams/${exam.id}/register?format=csv`,
        auditorUser,
      ),
      { params: Promise.resolve({ id: exam.id }) },
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("TU/2023/CSC/0042");
    expect(csvText).toContain("BK-1042");
    expect(csvText).toContain("TU/2024/BUS/0118");
    expect(csvText).toContain("Signed HOD carryover clearance slip presented");
  });
});
