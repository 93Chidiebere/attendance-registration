import path from "path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { getDb, resetDbSingleton } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import type { AuthenticatedUser, UserRole } from "@/lib/auth/types";
import { generateSessionsForDateRange } from "@/lib/sessions/service";

import { GET as readinessGet } from "@/app/api/admin/readiness/route";

function makeGetRequest(url: string, user: AuthenticatedUser): NextRequest {
  const token = createSessionToken(user);
  return new NextRequest(url, {
    method: "GET",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${token}`,
      "x-forwarded-for": "10.20.1.15",
    },
  });
}

describe("Phase 10 Pilot Readiness Integration Tests", () => {
  let adminUser: AuthenticatedUser;
  let auditorUser: AuthenticatedUser;
  let lecturerUser: AuthenticatedUser;
  let studentUser: AuthenticatedUser;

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
      process.env.SESSION_SECRET || "phase10-integration-test-secret-32-chars-minimum";
    process.env.BIOMETRIC_ENCRYPTION_KEY =
      process.env.BIOMETRIC_ENCRYPTION_KEY || "phase10-biometric-key-32-chars-minimum-1234";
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
    lecturerUser = await loadUser("TU/STAFF/CSC/014");
    studentUser = await loadUser("TU/2023/CSC/0042");
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("enforces RBAC on /api/admin/readiness (403 student/lecturer, 200 admin/auditor) and reflects live readiness state", async () => {
    const db = getDb();

    // Student and Lecturer must be denied
    const stuRes = await readinessGet(
      makeGetRequest("https://trinityattendance.online/api/admin/readiness", studentUser),
    );
    expect(stuRes.status).toBe(403);

    const lecRes = await readinessGet(
      makeGetRequest("https://trinityattendance.online/api/admin/readiness", lecturerUser),
    );
    expect(lecRes.status).toBe(403);

    // Before generating sessions, sessions_generated should be "warn"
    const beforeRes = await readinessGet(
      makeGetRequest("https://trinityattendance.online/api/admin/readiness", adminUser),
    );
    expect(beforeRes.status).toBe(200);
    const beforeBody = await beforeRes.json();

    const byIdBefore = Object.fromEntries(
      beforeBody.checks.map((c: { id: string; status: string }) => [c.id, c.status]),
    );
    expect(byIdBefore.database_migrations).toBe("pass");
    expect(byIdBefore.audit_immutability_trigger).toBe("pass");
    expect(byIdBefore.pilot_dataset_seeded).toBe("pass");
    expect(byIdBefore.security_secrets).toBe("pass");
    expect(byIdBefore.sessions_generated).toBe("warn");

    // Generate sessions and verify Auditor sees sessions_generated = "pass" and 0 failures
    await generateSessionsForDateRange(db, {
      fromDate: "2026-10-05",
      toDate: "2026-10-09",
    });

    const afterRes = await readinessGet(
      makeGetRequest("https://trinityattendance.online/api/admin/readiness", auditorUser),
    );
    expect(afterRes.status).toBe(200);
    const afterBody = await afterRes.json();

    const byIdAfter = Object.fromEntries(
      afterBody.checks.map((c: { id: string; status: string }) => [c.id, c.status]),
    );
    expect(byIdAfter.sessions_generated).toBe("pass");
    expect(afterBody.summary.failed).toBe(0);
    expect(afterBody.activePolicy.proximityEnforcementEnabled).toBe(false);
    expect(afterBody.activePolicy.eligibilityThresholdPct).toBe(75);
  });
});
