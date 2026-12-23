import path from "path";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { createDb, getDb, resetDbSingleton } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, generateCsrfToken } from "@/lib/auth/csrf";
import type { AuthenticatedUser, UserRole } from "@/lib/auth/types";
import { setRuntimeConfigSetting } from "@/lib/config/service";
import { generateSessionsForDateRange, openClassSession } from "@/lib/sessions/service";
import { institutionLocalToUtc } from "@/lib/sessions/state-machine";
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { resetRateLimiters } from "@/lib/security/rate-limit";
import { resetObservabilityMetrics } from "@/lib/observability/metrics";
import { runBackupRestoreDrill } from "@/lib/db/backup";

import { POST as scanValidatePost } from "@/app/api/scan/validate/route";
import { POST as scanSubmitPost } from "@/app/api/scan/submit/route";
import { GET as adminMetricsGet } from "@/app/api/admin/metrics/route";

function makeAuthedRequest(
  url: string,
  user: AuthenticatedUser,
  init?: { method?: string; body?: unknown; ip?: string },
): NextRequest {
  const sessionToken = createSessionToken(user);
  const csrfToken = generateCsrfToken();
  const headers: Record<string, string> = {
    cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    "x-forwarded-for": init?.ip ?? "10.20.3.55",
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

describe("Phase 9 Hardening Integration Tests (Rate Limit, Metrics & Backup/Restore Drill)", () => {
  let adminUser: AuthenticatedUser;
  let auditorUser: AuthenticatedUser;
  let lecturerUser: AuthenticatedUser;
  let studentUser: AuthenticatedUser;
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
    await setRuntimeConfigSetting(db, { key: "FACE_VERIFICATION_ENABLED", value: false });
    await setRuntimeConfigSetting(db, { key: "ATTEMPT_RATE_LIMIT_PER_DEVICE", value: 4 });

    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    await importFromPortalAdapter(db, adapter, { actorId: null, ip: "127.0.0.1" });

    adminUser = await loadUser("TU/STAFF/REG/001");
    auditorUser = await loadUser("TU/STAFF/AUD/001");
    lecturerUser = await loadUser("TU/STAFF/CSC/014");
    studentUser = await loadUser("TU/2023/CSC/0042");

    await generateSessionsForDateRange(db, {
      fromDate: "2026-10-05",
      toDate: "2026-10-09",
    });

    const sessRes = await db.query<{ id: string }>(
      `SELECT cs.id
         FROM class_sessions cs
         JOIN course_offerings co ON co.id = cs.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301'
        ORDER BY cs.scheduled_start ASC
        LIMIT 1`,
    );
    csc301SessionId = sessRes.rows[0]!.id;

    // Open session at its scheduled start time (then test live scans using a current-window session)
    const openTimeUtc = institutionLocalToUtc("2026-10-07", "09:00");
    await openClassSession(db, {
      sessionId: csc301SessionId,
      actor: lecturerUser,
      ip: "10.20.3.10",
      now: openTimeUtc,
    });
    // Adjust opened_at to NOW() so real-time route handler validate/submit runs inside scan window
    await db.query(`UPDATE class_sessions SET opened_at = NOW() WHERE id = $1`, [csc301SessionId]);
  });

  beforeEach(() => {
    resetRateLimiters();
    resetObservabilityMetrics();
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("enforces HTTP 429 RATE_LIMITED with Retry-After on /api/scan/validate and logs audit event", async () => {
    const db = getDb();
    const deviceId = "phase9-abuse-device-001";

    // Send 4 invalid-token attempts (matches ATTEMPT_RATE_LIMIT_PER_DEVICE = 4)
    for (let i = 0; i < 4; i += 1) {
      const req = makeAuthedRequest("http://localhost:3000/api/scan/validate", studentUser, {
        method: "POST",
        body: { token: "TU1.invalidtokenpayload.badhmac0000", device_id: deviceId },
      });
      const res = await scanValidatePost(req);
      expect(res.status).toBe(400);
    }

    // 5th attempt from the same device must return 429 RATE_LIMITED with Retry-After header
    const blockedReq = makeAuthedRequest("http://localhost:3000/api/scan/validate", studentUser, {
      method: "POST",
      body: { token: "TU1.invalidtokenpayload.badhmac0000", device_id: deviceId },
    });
    const blockedRes = await scanValidatePost(blockedReq);
    expect(blockedRes.status).toBe(429);
    expect(Number(blockedRes.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const blockedBody = await blockedRes.json();
    expect(blockedBody.error.code).toBe("RATE_LIMITED");

    // Verify audit_log recorded security.rate_limited
    const auditRes = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
         FROM audit_log
        WHERE action = 'security.rate_limited' AND entity_id = 'scan_validate'`,
    );
    expect(Number(auditRes.rows[0]!.count)).toBeGreaterThanOrEqual(1);
  });

  it("enforces RBAC on /api/admin/metrics and reports live latency + per-venue telemetry", async () => {
    const db = getDb();

    // Student and Lecturer must receive 403
    const studentRes = await adminMetricsGet(
      makeAuthedRequest("http://localhost:3000/api/admin/metrics", studentUser),
    );
    expect(studentRes.status).toBe(403);

    const lecturerRes = await adminMetricsGet(
      makeAuthedRequest("http://localhost:3000/api/admin/metrics", lecturerUser),
    );
    expect(lecturerRes.status).toBe(403);

    // Execute one real scan validate + submit through the instrumented HTTP routes
    const qr = await issueSessionQrSnapshot(db, {
      sessionId: csc301SessionId,
      user: lecturerUser,
      nowMs: Date.now(),
    });

    const valRes = await scanValidatePost(
      makeAuthedRequest("http://localhost:3000/api/scan/validate", studentUser, {
        method: "POST",
        body: { token: qr.token, device_id: "phase9-clean-device-001" },
        ip: "10.20.3.25",
      }),
    );
    expect(valRes.status).toBe(200);
    const valBody = await valRes.json();
    expect(valBody.ticketId).toBeTruthy();

    const subRes = await scanSubmitPost(
      makeAuthedRequest("http://localhost:3000/api/scan/submit", studentUser, {
        method: "POST",
        body: {
          ticket_id: valBody.ticketId,
          device_id: "phase9-clean-device-001",
          idempotency_key: "phase9-idem-001",
          proximity: { location_status: "denied" },
        },
        ip: "10.20.3.25",
      }),
    );
    expect(subRes.status).toBe(201);

    // Admin and Auditor both get 200 with populated latency & database metrics
    for (const allowedUser of [adminUser, auditorUser]) {
      const res = await adminMetricsGet(
        makeAuthedRequest("http://localhost:3000/api/admin/metrics", allowedUser),
      );
      expect(res.status).toBe(200);
      const metrics = await res.json();
      expect(metrics.process.latency.scanValidate.count).toBeGreaterThanOrEqual(1);
      expect(metrics.process.latency.scanSubmit.count).toBeGreaterThanOrEqual(1);
      expect(metrics.database.attendanceAllTime.total).toBeGreaterThanOrEqual(1);
      expect(metrics.database.venueFailureRates.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("completes full logical backup & restore drill with 100% row-count parity and intact audit immutability", async () => {
    const sourceDb = getDb();
    const targetDb = createDb("pglite://memory");

    try {
      const drill = await runBackupRestoreDrill(sourceDb, targetDb);
      expect(drill.checksumVerified).toBe(true);
      expect(drill.mismatches).toEqual([]);
      expect(drill.totalTablesVerified).toBeGreaterThanOrEqual(20);
      expect(drill.totalRowsRestored).toBeGreaterThan(500);
      expect(drill.auditRowCount).toBeGreaterThan(0);
      expect(drill.auditLogImmutableAfterRestore).toBe(true);
    } finally {
      await targetDb.close();
    }
  });
});
