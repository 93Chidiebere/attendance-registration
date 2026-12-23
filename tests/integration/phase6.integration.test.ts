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
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { purgeExpiredFaceCaptures } from "@/lib/face/service";
import type { FaceCaptureFrame, LivenessPrompt } from "@/lib/face/types";

import { POST as consentPost } from "@/app/api/face/consent/route";
import { POST as challengePost } from "@/app/api/face/challenge/route";
import { POST as enrolPost } from "@/app/api/face/enrol/route";
import { GET as faceStatusGet } from "@/app/api/face/status/route";
import { POST as scanValidatePost } from "@/app/api/scan/validate/route";
import { POST as scanSubmitPost } from "@/app/api/scan/submit/route";
import { GET as adminMetricsGet } from "@/app/api/admin/face/metrics/route";
import { POST as adminEnrolDecidePost } from "@/app/api/admin/face/enrolments/[studentId]/decision/route";
import {
  DELETE as adminBiometricsDelete,
  GET as adminBiometricsExport,
} from "@/app/api/admin/students/[id]/biometrics/route";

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

function buildValidFrames(subjectId: string, prompt: LivenessPrompt): FaceCaptureFrame[] {
  const now = Date.now();
  const enc = (suffix: string) =>
    Buffer.from(`LIVE_SUBJECT:${subjectId}|${suffix}`, "utf8").toString("base64");

  if (prompt === "blink") {
    return [
      { dataBase64: enc("f1-a"), capturedAtMs: now - 900, clientMetrics: { eyeAspectRatio: 0.33, brightness: 0.5, moireScore: 0.05 } },
      { dataBase64: enc("f2-bbbb"), capturedAtMs: now - 450, clientMetrics: { eyeAspectRatio: 0.12, brightness: 0.51, moireScore: 0.05 } },
      { dataBase64: enc("f3-ccccccc"), capturedAtMs: now, clientMetrics: { eyeAspectRatio: 0.32, brightness: 0.5, moireScore: 0.05 } },
    ];
  }
  if (prompt === "turn_left") {
    return [
      { dataBase64: enc("f1-a"), capturedAtMs: now - 900, clientMetrics: { yawDeg: 0, brightness: 0.5, moireScore: 0.05 } },
      { dataBase64: enc("f2-bbbb"), capturedAtMs: now - 450, clientMetrics: { yawDeg: -16, brightness: 0.5, moireScore: 0.05 } },
      { dataBase64: enc("f3-ccccccc"), capturedAtMs: now, clientMetrics: { yawDeg: -1, brightness: 0.5, moireScore: 0.05 } },
    ];
  }
  return [
    { dataBase64: enc("f1-a"), capturedAtMs: now - 900, clientMetrics: { yawDeg: 0, brightness: 0.5, moireScore: 0.05 } },
    { dataBase64: enc("f2-bbbb"), capturedAtMs: now - 450, clientMetrics: { yawDeg: 18, brightness: 0.5, moireScore: 0.05 } },
    { dataBase64: enc("f3-ccccccc"), capturedAtMs: now, clientMetrics: { yawDeg: 1, brightness: 0.5, moireScore: 0.05 } },
  ];
}

describe("Phase 6 Face Enrolment, Liveness, Shared-Device Rule & NDPA Integration Tests", () => {
  let adminUser: AuthenticatedUser;
  let cscLecturer: AuthenticatedUser;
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

    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    await importFromPortalAdapter(db, adapter, { actorId: null, ip: "127.0.0.1" });

    adminUser = await loadUser("TU/STAFF/REG/001");
    cscLecturer = await loadUser("TU/STAFF/CSC/014");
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

    await openClassSession(db, {
      sessionId: csc301SessionId,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now: new Date(),
      forceUnauthorised: true,
    });
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("enforces explicit consent, enrols against portal photo, queues mismatches for admin review, and supports non-biometric opt-out", async () => {
    // 1. Enrolment before consent -> 403 CONSENT_REQUIRED
    const ch0 = await (
      await challengePost(
        makeAuthedRequest("http://localhost:3000/api/face/challenge", stu1, {
          method: "POST",
          body: { purpose: "enrol" },
        }),
      )
    ).json();

    const noConsentRes = await enrolPost(
      makeAuthedRequest("http://localhost:3000/api/face/enrol", stu1, {
        method: "POST",
        body: {
          challenge_id: ch0.challenge.challengeId,
          frames: buildValidFrames(stu1.portalRef!, ch0.challenge.prompt),
        },
      }),
    );
    expect(noConsentRes.status).toBe(403);
    expect((await noConsentRes.json()).error.code).toBe("CONSENT_REQUIRED");

    // 2. Student 1 grants biometric consent and enrols matching portal photo -> active
    const c1 = await consentPost(
      makeAuthedRequest("http://localhost:3000/api/face/consent", stu1, {
        method: "POST",
        body: { mode: "biometric_face" },
      }),
    );
    expect(c1.status).toBe(201);

    const enrol1Res = await enrolPost(
      makeAuthedRequest("http://localhost:3000/api/face/enrol", stu1, {
        method: "POST",
        body: {
          challenge_id: ch0.challenge.challengeId,
          frames: buildValidFrames(stu1.portalRef!, ch0.challenge.prompt),
        },
      }),
    );
    expect(enrol1Res.status).toBe(201);
    const enrol1 = await enrol1Res.json();
    expect(enrol1.template.status).toBe("active");
    expect(enrol1.needsAdminReview).toBe(false);

    const status1 = await (
      await faceStatusGet(makeAuthedRequest("http://localhost:3000/api/face/status", stu1))
    ).json();
    expect(status1.templateStatus).toBe("active");

    // 3. Student 2 grants consent, enrols with non-matching portal photo -> queued for admin review
    await consentPost(
      makeAuthedRequest("http://localhost:3000/api/face/consent", stu2, {
        method: "POST",
        body: { mode: "biometric_face" },
      }),
    );
    const ch2 = await (
      await challengePost(
        makeAuthedRequest("http://localhost:3000/api/face/challenge", stu2, {
          method: "POST",
          body: { purpose: "enrol" },
        }),
      )
    ).json();
    const enrol2Res = await enrolPost(
      makeAuthedRequest("http://localhost:3000/api/face/enrol", stu2, {
        method: "POST",
        body: {
          challenge_id: ch2.challenge.challengeId,
          frames: buildValidFrames("different-face-from-old-photo", ch2.challenge.prompt),
        },
      }),
    );
    expect(enrol2Res.status).toBe(201);
    const enrol2 = await enrol2Res.json();
    expect(enrol2.template.status).toBe("pending_admin_review");
    expect(enrol2.needsAdminReview).toBe(true);

    // Admin reviews & approves Student 2's template
    const approve2 = await adminEnrolDecidePost(
      makeAuthedRequest(
        `http://localhost:3000/api/admin/face/enrolments/${stu2.id}/decision`,
        adminUser,
        { method: "POST", body: { decision: "active" } },
      ),
      { params: Promise.resolve({ studentId: stu2.id }) },
    );
    expect(approve2.status).toBe(200);

    // 4. Student 3 chooses non-biometric supervised alternative -> opted_out
    await consentPost(
      makeAuthedRequest("http://localhost:3000/api/face/consent", stu3, {
        method: "POST",
        body: { mode: "non_biometric_alternative" },
      }),
    );
    const status3 = await (
      await faceStatusGet(makeAuthedRequest("http://localhost:3000/api/face/status", stu3))
    ).json();
    expect(status3.templateStatus).toBe("opted_out");
  });

  it("blocks photo/screen replays & impostors at scan, accepts live verified face without storing raw frames, and flags shared_device across all records", async () => {
    const db = getDb();
    const snap = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: cscLecturer,
    });

    // Student 1 validates QR on shared phone "shared-phone-01" on venue Wi-Fi
    const val1 = await (
      await scanValidatePost(
        makeAuthedRequest("http://localhost:3000/api/scan/validate", stu1, {
          method: "POST",
          ip: "10.20.3.71",
          body: { token: snap.token, device_id: "shared-phone-01" },
        }),
      )
    ).json();
    expect(val1.livenessChallenge).toBeTruthy();

    // 1. Static photo replay -> 403 LIVENESS_FAILED
    const staticFrame = Buffer.from(`LIVE_SUBJECT:${stu1.portalRef}|static`, "utf8").toString(
      "base64",
    );
    const photoReplay = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", stu1, {
        method: "POST",
        ip: "10.20.3.71",
        body: {
          ticket_id: val1.ticketId,
          device_id: "shared-phone-01",
          face: {
            challenge_id: val1.livenessChallenge.challengeId,
            frames: [
              { dataBase64: staticFrame, capturedAtMs: Date.now() - 900 },
              { dataBase64: staticFrame, capturedAtMs: Date.now() - 450 },
              { dataBase64: staticFrame, capturedAtMs: Date.now() },
            ],
          },
        },
      }),
    );
    expect(photoReplay.status).toBe(403);
    expect((await photoReplay.json()).error.code).toBe("LIVENESS_FAILED");

    // 2. Live impostor face -> 403 FACE_MISMATCH
    const impostorRes = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", stu1, {
        method: "POST",
        ip: "10.20.3.71",
        body: {
          ticket_id: val1.ticketId,
          device_id: "shared-phone-01",
          face: {
            challenge_id: val1.livenessChallenge.challengeId,
            frames: buildValidFrames("impostor-face-999", val1.livenessChallenge.prompt),
          },
        },
      }),
    );
    expect(impostorRes.status).toBe(403);
    expect((await impostorRes.json()).error.code).toBe("FACE_MISMATCH");

    // Record how many flagged captures existed before the genuine scan
    const capturesBefore = (
      await db.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM flagged_face_captures")
    ).rows[0]!.c;

    // 3. Genuine live face on same ticket (retry succeeded!) -> 201 Present, ZERO new raw frames stored
    const ok1Res = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", stu1, {
        method: "POST",
        ip: "10.20.3.71",
        body: {
          ticket_id: val1.ticketId,
          device_id: "shared-phone-01",
          face: {
            challenge_id: val1.livenessChallenge.challengeId,
            frames: buildValidFrames(stu1.portalRef!, val1.livenessChallenge.prompt),
          },
        },
      }),
    );
    expect(ok1Res.status).toBe(201);
    const ok1 = await ok1Res.json();
    expect(ok1.record.status).toBe("present");
    expect(ok1.record.liveness_passed).toBe(true);
    expect(ok1.record.face_score).toBeGreaterThan(0.9);

    const capturesAfter = (
      await db.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM flagged_face_captures")
    ).rows[0]!.c;
    expect(capturesAfter).toBe(capturesBefore);

    // 4. Shared-device cap rule (DEVICE_MAX_STUDENTS_PER_SESSION=1):
    // Student 2 checks in on the SAME "shared-phone-01" with Student 2's own live face ->
    // BOTH Student 1 AND Student 2 records become pending_review with 'shared_device' flag!
    const val2 = await (
      await scanValidatePost(
        makeAuthedRequest("http://localhost:3000/api/scan/validate", stu2, {
          method: "POST",
          ip: "10.20.3.71",
          body: { token: snap.token, device_id: "shared-phone-01" },
        }),
      )
    ).json();

    const ok2Res = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", stu2, {
        method: "POST",
        ip: "10.20.3.71",
        body: {
          ticket_id: val2.ticketId,
          device_id: "shared-phone-01",
          face: {
            challenge_id: val2.livenessChallenge.challengeId,
            frames: buildValidFrames("different-face-from-old-photo", val2.livenessChallenge.prompt),
          },
        },
      }),
    );
    expect(ok2Res.status).toBe(201);
    const ok2 = await ok2Res.json();
    expect(ok2.record.status).toBe("pending_review");
    expect(ok2.record.flags).toContain("shared_device");

    // Verify Student 1's earlier record was ALSO flipped to pending_review + shared_device!
    const stu1Row = (
      await db.query<{ status: string; flags: string[] }>(
        "SELECT status, flags FROM attendance_records WHERE id = $1",
        [ok1.record.id],
      )
    ).rows[0]!;
    expect(stu1Row.status).toBe("pending_review");
    expect(stu1Row.flags).toContain("shared_device");

    // 5. Non-biometric opted-out Student 3 scans cleanly without camera -> pending_review + non_biometric_supervised
    const val3 = await (
      await scanValidatePost(
        makeAuthedRequest("http://localhost:3000/api/scan/validate", stu3, {
          method: "POST",
          ip: "10.20.3.73",
          body: { token: snap.token, device_id: "phone-stu3-only" },
        }),
      )
    ).json();
    expect(val3.faceStatus).toBe("opted_out");
    expect(val3.livenessChallenge).toBeNull();

    const ok3Res = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", stu3, {
        method: "POST",
        ip: "10.20.3.73",
        body: { ticket_id: val3.ticketId, device_id: "phone-stu3-only" },
      }),
    );
    expect(ok3Res.status).toBe(201);
    const ok3 = await ok3Res.json();
    expect(ok3.record.status).toBe("pending_review");
    expect(ok3.record.flags).toContain("non_biometric_supervised");
  });

  it("provides admin score metrics, purges expired captures past retention, and supports NDPA 2023 export & deletion", async () => {
    const db = getDb();

    // Admin metrics histogram
    const metricsRes = await adminMetricsGet(
      makeAuthedRequest("http://localhost:3000/api/admin/face/metrics", adminUser),
    );
    expect(metricsRes.status).toBe(200);
    const metrics = await metricsRes.json();
    expect(metrics.totalScoredScans).toBeGreaterThanOrEqual(2);
    expect(metrics.histogram).toHaveLength(10);

    // Retention purge past 31 days erases flagged captures
    const future31d = new Date(Date.now() + 31 * 86_400_000);
    const purgeRes = await purgeExpiredFaceCaptures(db, {
      now: future31d,
      actorId: adminUser.id,
      ip: "127.0.0.1",
    });
    expect(purgeRes.purgedCount).toBeGreaterThanOrEqual(2);

    const unpurged = (
      await db.query<{ c: number }>(
        "SELECT COUNT(*)::int AS c FROM flagged_face_captures WHERE purged_at IS NULL",
      )
    ).rows[0]!.c;
    expect(unpurged).toBe(0);

    // NDPA 2023 Biometric Export
    const expRes = await adminBiometricsExport(
      makeAuthedRequest(`http://localhost:3000/api/admin/students/${stu1.id}/biometrics`, adminUser),
      { params: Promise.resolve({ id: stu1.id }) },
    );
    expect(expRes.status).toBe(200);
    const expBody = await expRes.json();
    expect(expBody.faceTemplate.has_encrypted_template).toBe(true);
    expect(expBody.consents.length).toBeGreaterThanOrEqual(1);

    // NDPA 2023 Biometric Erasure
    const delRes = await adminBiometricsDelete(
      makeAuthedRequest(`http://localhost:3000/api/admin/students/${stu1.id}/biometrics`, adminUser, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: stu1.id }) },
    );
    expect(delRes.status).toBe(200);
    const delBody = await delRes.json();
    expect(delBody.templatesDeleted).toBe(1);
    expect(delBody.consentsRevoked).toBeGreaterThanOrEqual(1);
  });
});
