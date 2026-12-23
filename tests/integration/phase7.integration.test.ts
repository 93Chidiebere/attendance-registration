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
import { institutionLocalToUtc } from "@/lib/sessions/state-machine";
import { reportLecturerAbsent } from "@/lib/governance/service";

import { POST as overridePost } from "@/app/api/sessions/[id]/override/route";
import { POST as overrideDecisionPost } from "@/app/api/overrides/[id]/decision/route";
import { POST as disputePost } from "@/app/api/records/[id]/dispute/route";
import { POST as disputeDecisionPost } from "@/app/api/disputes/[id]/decision/route";
import { GET as hodAbsentGet } from "@/app/api/hod/lecturer-absent/route";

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

describe("Phase 7 Overrides, Disputes & Lecturer-Absent Integration Tests", () => {
  let cscLecturer: AuthenticatedUser;
  let busLecturer: AuthenticatedUser;
  let cscHod: AuthenticatedUser;
  let busHod: AuthenticatedUser;
  let stu1: AuthenticatedUser;
  let stu2: AuthenticatedUser;
  let unregisteredBusStudent: AuthenticatedUser;
  let csc301SessionIds: string[];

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

    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    await importFromPortalAdapter(db, adapter, { actorId: null, ip: "127.0.0.1" });

    cscLecturer = await loadUser("TU/STAFF/CSC/014");
    busLecturer = await loadUser("TU/STAFF/BUS/012");
    cscHod = await loadUser("TU/STAFF/CSC/002");
    busHod = await loadUser("TU/STAFF/BUS/001");
    stu1 = await loadUser("TU/2023/CSC/0042");
    unregisteredBusStudent = await loadUser("TU/2024/BUS/0118");

    const other = await db.query<{ matric_or_staff_no: string }>(
      `SELECT u.matric_or_staff_no
         FROM registrations r
         JOIN users u ON u.id = r.student_id
         JOIN course_offerings co ON co.id = r.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301' AND u.matric_or_staff_no <> 'TU/2023/CSC/0042'
        ORDER BY u.matric_or_staff_no ASC
        LIMIT 1`,
    );
    stu2 = await loadUser(other.rows[0]!.matric_or_staff_no);

    // Generate 5 weeks of sessions so we have 5 distinct CSC301 Wednesdays
    await generateSessionsForDateRange(db, { fromDate: "2026-10-05", toDate: "2026-11-08" });

    const sessRows = await db.query<{ id: string }>(
      `SELECT cs.id FROM class_sessions cs
         JOIN course_offerings co ON co.id = cs.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301'
        ORDER BY cs.session_date ASC`,
    );
    csc301SessionIds = sessRows.rows.map((r) => r.id);
    expect(csc301SessionIds.length).toBeGreaterThanOrEqual(5);

    // Open first 4 CSC301 sessions; leave the 5th unopened for lecturer-absent evidence test!
    for (let i = 0; i < 4; i++) {
      await openClassSession(db, {
        sessionId: csc301SessionIds[i]!,
        actor: cscLecturer,
        ip: "10.20.3.10",
        now: new Date(),
        forceUnauthorised: true,
      });
    }
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("enforces reason-coded individual overrides, semester cap (>3 requires HOD approval), RBAC, and audit trail", async () => {
    const db = getDb();

    // Cross-lecturer (BUS lecturer) cannot override CSC301 -> 403
    const crossOv = await overridePost(
      makeAuthedRequest(
        `http://localhost:3000/api/sessions/${csc301SessionIds[0]}/override`,
        busLecturer,
        {
          method: "POST",
          body: { student_id_or_matric: stu1.matricOrStaffNo, reason_code: "dead_battery" },
        },
      ),
      { params: Promise.resolve({ id: csc301SessionIds[0]! }) },
    );
    expect(crossOv.status).toBe(403);

    // First 3 overrides within cap (OVERRIDE_CAP_PER_STUDENT_SEMESTER=3) -> approved immediately
    for (let i = 0; i < 3; i++) {
      const res = await overridePost(
        makeAuthedRequest(
          `http://localhost:3000/api/sessions/${csc301SessionIds[i]}/override`,
          cscLecturer,
          {
            method: "POST",
            body: {
              student_id_or_matric: stu1.matricOrStaffNo,
              reason_code: i === 0 ? "dead_battery" : i === 1 ? "lost_phone" : "technical_failure",
              note: `Override #${i + 1}`,
            },
          },
        ),
        { params: Promise.resolve({ id: csc301SessionIds[i]! }) },
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.aboveCap).toBe(false);
      expect(body.override.status).toBe("approved");
      expect(body.record.status).toBe("present");
    }

    // 4th override exceeds cap -> queued for HOD approval, record held as pending_review
    const fourthRes = await overridePost(
      makeAuthedRequest(
        `http://localhost:3000/api/sessions/${csc301SessionIds[3]}/override`,
        cscLecturer,
        {
          method: "POST",
          body: {
            student_id_or_matric: stu1.matricOrStaffNo,
            reason_code: "medical_exception",
            note: "4th override in semester",
          },
        },
      ),
      { params: Promise.resolve({ id: csc301SessionIds[3]! }) },
    );
    expect(fourthRes.status).toBe(201);
    const fourth = await fourthRes.json();
    expect(fourth.aboveCap).toBe(true);
    expect(fourth.override.status).toBe("pending_hod_approval");
    expect(fourth.record.status).toBe("pending_review");

    // Cross-department HOD (BUS HOD) blocked from approving CSC override -> 403
    const busApprove = await overrideDecisionPost(
      makeAuthedRequest(
        `http://localhost:3000/api/overrides/${fourth.override.id}/decision`,
        busHod,
        { method: "POST", body: { decision: "approved" } },
      ),
      { params: Promise.resolve({ id: fourth.override.id }) },
    );
    expect(busApprove.status).toBe(403);

    // CSC HOD approves above-cap override -> updates record to present & writes audit entry
    const cscApprove = await overrideDecisionPost(
      makeAuthedRequest(
        `http://localhost:3000/api/overrides/${fourth.override.id}/decision`,
        cscHod,
        {
          method: "POST",
          body: { decision: "approved", decision_note: "Medical slip verified" },
        },
      ),
      { params: Promise.resolve({ id: fourth.override.id }) },
    );
    expect(cscApprove.status).toBe(200);
    const approvedOv = await cscApprove.json();
    expect(approvedOv.override.status).toBe("approved");

    const recRow = (
      await db.query<{ status: string }>("SELECT status FROM attendance_records WHERE id = $1", [
        fourth.record.id,
      ])
    ).rows[0]!;
    expect(recRow.status).toBe("present");

    const auditCount = (
      await db.query<{ c: number }>(
        "SELECT COUNT(*)::int AS c FROM audit_log WHERE entity_type = 'manual_override'",
      )
    ).rows[0]!.c;
    expect(auditCount).toBe(5); // 3 within-cap + 1 above-cap pending + 1 HOD approval
  });

  it("supports student dispute submission, duplicate prevention, RBAC isolation, and audited resolution", async () => {
    const db = getDb();

    // Seed a rejected scan record for stu2 in session 0
    const rejRes = await db.query<{ id: string }>(
      `INSERT INTO attendance_records (
         class_session_id, student_id, status, proximity_confidence, verification_method, flags
       )
       VALUES ($1, $2, 'rejected', 'low', 'scan', ARRAY['far_from_campus'])
       RETURNING id`,
      [csc301SessionIds[0], stu2.id],
    );
    const recordId = rejRes.rows[0]!.id;

    // Another student cannot dispute stu2's record -> 403
    const otherStuDispute = await disputePost(
      makeAuthedRequest(`http://localhost:3000/api/records/${recordId}/dispute`, stu1, {
        method: "POST",
        body: { note: "Not my record" },
      }),
      { params: Promise.resolve({ id: recordId }) },
    );
    expect(otherStuDispute.status).toBe(403);

    // stu2 submits dispute -> 201
    const dpRes = await disputePost(
      makeAuthedRequest(`http://localhost:3000/api/records/${recordId}/dispute`, stu2, {
        method: "POST",
        body: { note: "GPS drifted inside Science Block basement" },
      }),
      { params: Promise.resolve({ id: recordId }) },
    );
    expect(dpRes.status).toBe(201);
    const dp = (await dpRes.json()).dispute;

    // Duplicate open dispute blocked -> 409
    const dupDp = await disputePost(
      makeAuthedRequest(`http://localhost:3000/api/records/${recordId}/dispute`, stu2, {
        method: "POST",
        body: { note: "Second click" },
      }),
      { params: Promise.resolve({ id: recordId }) },
    );
    expect(dupDp.status).toBe(409);

    // Cross-department HOD blocked -> 403
    const busDecide = await disputeDecisionPost(
      makeAuthedRequest(`http://localhost:3000/api/disputes/${dp.id}/decision`, busHod, {
        method: "POST",
        body: { decision: "resolved_present" },
      }),
      { params: Promise.resolve({ id: dp.id }) },
    );
    expect(busDecide.status).toBe(403);

    // CSC HOD resolves dispute as resolved_present -> updates attendance_records & writes audit entry
    const resolveRes = await disputeDecisionPost(
      makeAuthedRequest(`http://localhost:3000/api/disputes/${dp.id}/decision`, cscHod, {
        method: "POST",
        body: { decision: "resolved_present", decision_note: "Confirmed on attendance sheet" },
      }),
      { params: Promise.resolve({ id: dp.id }) },
    );
    expect(resolveRes.status).toBe(200);

    const recAfter = (
      await db.query<{ status: string }>("SELECT status FROM attendance_records WHERE id = $1", [
        recordId,
      ])
    ).rows[0]!;
    expect(recAfter.status).toBe("present");

    const dpAudits = await db.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY at ASC",
      [dp.id],
    );
    expect(dpAudits.rows.map((r) => r.action)).toEqual(["dispute.submitted", "dispute.resolved"]);
  });

  it("enforces timing/registration/proximity on lecturer-absent reports and aggregates evidence for HOD", async () => {
    const db = getDb();
    const unopenedSessionId = csc301SessionIds[4]!; // Wed 2026-11-04 09:00-11:00 Lagos

    // 1. Before scheduled start (08:30 Lagos) -> rejected VALIDATION_ERROR
    await expect(
      reportLecturerAbsent(db, {
        sessionId: unopenedSessionId,
        student: stu1,
        ip: "10.20.3.60",
        proximity: { locationStatus: "unavailable" },
        now: institutionLocalToUtc("2026-11-04", "08:30"),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // 2. Already open session -> rejected INVALID_STATE_TRANSITION
    await expect(
      reportLecturerAbsent(db, {
        sessionId: csc301SessionIds[0]!,
        student: stu1,
        ip: "10.20.3.60",
        proximity: { locationStatus: "unavailable" },
        now: institutionLocalToUtc("2026-11-04", "09:15"),
      }),
    ).rejects.toMatchObject({ code: "INVALID_STATE_TRANSITION" });

    const pastStart = institutionLocalToUtc("2026-11-04", "09:20");

    // 3. Unregistered student -> NOT_REGISTERED
    await expect(
      reportLecturerAbsent(db, {
        sessionId: unopenedSessionId,
        student: unregisteredBusStudent,
        ip: "10.20.3.60",
        proximity: { locationStatus: "unavailable" },
        now: pastStart,
      }),
    ).rejects.toMatchObject({ code: "NOT_REGISTERED" });

    // 4. Registered student far from campus -> LOW_PROXIMITY
    await expect(
      reportLecturerAbsent(db, {
        sessionId: unopenedSessionId,
        student: stu1,
        ip: "197.210.55.10",
        proximity: { locationStatus: "granted", lat: 6.6018, lng: 3.3515, accuracyM: 25 },
        now: pastStart,
      }),
    ).rejects.toMatchObject({ code: "LOW_PROXIMITY" });

    // 5. Two registered students at Science Block Room 201 submit confirmations
    const rep1 = await reportLecturerAbsent(db, {
      sessionId: unopenedSessionId,
      student: stu1,
      ip: "10.20.3.61", // venue Wi-Fi match
      proximity: { locationStatus: "unavailable" },
      now: pastStart,
    });
    expect(rep1.totalConfirmations).toBe(1);

    const rep2 = await reportLecturerAbsent(db, {
      sessionId: unopenedSessionId,
      student: stu2,
      ip: "197.210.55.11", // mobile data inside venue coordinates
      proximity: { locationStatus: "granted", lat: 6.5097, lng: 3.3712, accuracyM: 20 },
      now: new Date(pastStart.getTime() + 60_000),
    });
    expect(rep2.totalConfirmations).toBe(2);

    // 6. HOD aggregated view shows CSC session with 2 confirmations; BUS HOD sees 0
    const cscEvRes = await hodAbsentGet(
      makeAuthedRequest("http://localhost:3000/api/hod/lecturer-absent", cscHod),
    );
    expect(cscEvRes.status).toBe(200);
    const cscEv = await cscEvRes.json();
    expect(cscEv.evidence).toHaveLength(1);
    expect(cscEv.evidence[0].confirmation_count).toBe(2);
    expect(cscEv.evidence[0].high_confidence_count).toBe(2);
    expect(cscEv.evidence[0].network_matched_count).toBe(1);

    const busEv = await (
      await hodAbsentGet(makeAuthedRequest("http://localhost:3000/api/hod/lecturer-absent", busHod))
    ).json();
    expect(busEv.evidence).toHaveLength(0);
  });
});
