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
import { issueSessionQrSnapshot } from "@/lib/qr/service";

import { POST as scanValidatePost } from "@/app/api/scan/validate/route";
import { POST as scanSubmitPost } from "@/app/api/scan/submit/route";
import { GET as reviewQueueGet } from "@/app/api/review/queue/route";
import { POST as reviewDecisionPost } from "@/app/api/review/[recordId]/decision/route";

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

describe("Phase 5 Proximity Confidence & Review Queue Integration Tests", () => {
  let cscLecturer: AuthenticatedUser;
  let busLecturer: AuthenticatedUser;
  let cscHod: AuthenticatedUser;
  let busHod: AuthenticatedUser;
  let auditor: AuthenticatedUser;
  let stu1: AuthenticatedUser;
  let stu2: AuthenticatedUser;
  let stu3: AuthenticatedUser;
  let csc301SessionId: string;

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
    // Phase 5 tests proximity confidence in isolation before Phase 6 face verification
    await setRuntimeConfigSetting(db, { key: "FACE_VERIFICATION_ENABLED", value: false });
    await setRuntimeConfigSetting(db, { key: "PROXIMITY_ENFORCEMENT_ENABLED", value: true });

    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    await importFromPortalAdapter(db, adapter, { actorId: null, ip: "127.0.0.1" });

    cscLecturer = await loadUser("TU/STAFF/CSC/014");
    busLecturer = await loadUser("TU/STAFF/BUS/012");
    cscHod = await loadUser("TU/STAFF/CSC/002");
    busHod = await loadUser("TU/STAFF/BUS/001");
    auditor = await loadUser("TU/STAFF/AUD/001");
    stu1 = await loadUser("TU/2023/CSC/0042");

    const others = await db.query<{ matric_or_staff_no: string }>(
      `SELECT u.matric_or_staff_no
         FROM registrations r
         JOIN users u ON u.id = r.student_id
         JOIN course_offerings co ON co.id = r.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301' AND u.matric_or_staff_no <> 'TU/2023/CSC/0042'
        ORDER BY u.matric_or_staff_no ASC
        LIMIT 2`,
    );
    stu2 = await loadUser(others.rows[0]!.matric_or_staff_no);
    stu3 = await loadUser(others.rows[1]!.matric_or_staff_no);

    await generateSessionsForDateRange(db, { fromDate: "2026-10-05", toDate: "2026-10-09" });
    csc301SessionId = (
      await db.query<{ id: string }>(
        `SELECT cs.id FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC301' AND cs.session_date = '2026-10-07'`,
      )
    ).rows[0]!.id;

    // Open session at current server time so live HTTP routes see fresh scan window
    const now = new Date();
    await openClassSession(db, {
      sessionId: csc301SessionId,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now,
      forceUnauthorised: true,
    });
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  async function scanAndSubmit(params: {
    student: AuthenticatedUser;
    deviceId: string;
    ip: string;
    proximity: {
      location_status: "granted" | "denied" | "unavailable";
      lat?: number | null;
      lng?: number | null;
      accuracy_m?: number | null;
    };
  }) {
    const db = getDb();
    const snap = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: cscLecturer,
    });

    const valRes = await scanValidatePost(
      makeAuthedRequest("http://localhost:3000/api/scan/validate", params.student, {
        method: "POST",
        ip: params.ip,
        body: { token: snap.token, device_id: params.deviceId },
      }),
    );
    expect(valRes.status).toBe(200);
    const valBody = await valRes.json();

    return scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", params.student, {
        method: "POST",
        ip: params.ip,
        body: {
          ticket_id: valBody.ticketId,
          device_id: params.deviceId,
          proximity: params.proximity,
        },
      }),
    );
  }

  it("evaluates High (venue Wi-Fi), Medium (denied GPS fallback), and Low (far from campus) and allows retry upgrade", async () => {
    // 1. High confidence: Student 1 on Science Block Room 201 Wi-Fi CIDR (10.20.3.0/24)
    const highRes = await scanAndSubmit({
      student: stu1,
      deviceId: "dev-p5-stu1",
      ip: "10.20.3.77",
      proximity: { location_status: "unavailable" },
    });
    expect(highRes.status).toBe(201);
    const highBody = await highRes.json();
    expect(highBody.record.status).toBe("present");
    expect(highBody.record.proximity_confidence).toBe("high");

    // 2. Medium confidence: Student 2 on mobile data with location DENIED + fresh QR -> pending_review
    const medRes = await scanAndSubmit({
      student: stu2,
      deviceId: "dev-p5-stu2",
      ip: "197.210.44.8",
      proximity: { location_status: "denied" },
    });
    expect(medRes.status).toBe(201);
    const medBody = await medRes.json();
    expect(medBody.record.status).toBe("pending_review");
    expect(medBody.record.proximity_confidence).toBe("medium");
    expect(medBody.record.flags).toEqual(
      expect.arrayContaining(["no_network_match", "location_denied"]),
    );

    // 3. Low confidence: Student 3 on mobile data in Ikeja (~10 km away) -> 403 LOW_PROXIMITY
    const lowRes = await scanAndSubmit({
      student: stu3,
      deviceId: "dev-p5-stu3",
      ip: "197.210.44.9",
      proximity: { location_status: "granted", lat: 6.6018, lng: 3.3515, accuracy_m: 25 },
    });
    expect(lowRes.status).toBe(403);
    const lowBody = await lowRes.json();
    expect(lowBody.error.code).toBe("LOW_PROXIMITY");

    // 4. Student 3 re-scans inside Science Block Room 201 (6.5097, 3.3712, acc 15m) -> upgrades rejected -> present
    const retryRes = await scanAndSubmit({
      student: stu3,
      deviceId: "dev-p5-stu3",
      ip: "197.210.44.9",
      proximity: { location_status: "granted", lat: 6.5097, lng: 3.3712, accuracy_m: 15 },
    });
    expect(retryRes.status).toBe(201);
    const retryBody = await retryRes.json();
    expect(retryBody.record.status).toBe("present");
    expect(retryBody.record.proximity_confidence).toBe("high");
  });

  it("scopes the review queue by lecturer/HOD RBAC and audits review decisions", async () => {
    const db = getDb();

    // CSC HOD & CSC Lecturer see Student 2's pending_review record
    const cscQueueRes = await reviewQueueGet(
      makeAuthedRequest("http://localhost:3000/api/review/queue", cscHod),
    );
    expect(cscQueueRes.status).toBe(200);
    const cscQueue = await cscQueueRes.json();
    expect(cscQueue.items).toHaveLength(1);
    const pendingId = cscQueue.items[0].id as string;

    // BUS HOD & BUS Lecturer see ZERO CSC review items
    const busHodQueue = await (
      await reviewQueueGet(makeAuthedRequest("http://localhost:3000/api/review/queue", busHod))
    ).json();
    expect(busHodQueue.items).toHaveLength(0);

    const busLecQueue = await (
      await reviewQueueGet(makeAuthedRequest("http://localhost:3000/api/review/queue", busLecturer))
    ).json();
    expect(busLecQueue.items).toHaveLength(0);

    // Cross-department HOD and read-only Auditor cannot decide CSC's record -> 403
    const busDecide = await reviewDecisionPost(
      makeAuthedRequest(`http://localhost:3000/api/review/${pendingId}/decision`, busHod, {
        method: "POST",
        body: { decision: "present" },
      }),
      { params: Promise.resolve({ recordId: pendingId }) },
    );
    expect(busDecide.status).toBe(403);

    const audDecide = await reviewDecisionPost(
      makeAuthedRequest(`http://localhost:3000/api/review/${pendingId}/decision`, auditor, {
        method: "POST",
        body: { decision: "present" },
      }),
      { params: Promise.resolve({ recordId: pendingId }) },
    );
    expect(audDecide.status).toBe(403);

    // CSC HOD resolves as present -> audited + student notified
    const approveRes = await reviewDecisionPost(
      makeAuthedRequest(`http://localhost:3000/api/review/${pendingId}/decision`, cscHod, {
        method: "POST",
        body: { decision: "present", note: "Confirmed visually in Science Block 201" },
      }),
      { params: Promise.resolve({ recordId: pendingId }) },
    );
    expect(approveRes.status).toBe(200);
    const approveBody = await approveRes.json();
    expect(approveBody.record.status).toBe("present");
    expect(approveBody.record.reviewed_by).toBe(cscHod.id);

    const audit = await db.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE entity_id = $1 AND action = 'review.decision'",
      [pendingId],
    );
    expect(audit.rows).toHaveLength(1);
  });
});
