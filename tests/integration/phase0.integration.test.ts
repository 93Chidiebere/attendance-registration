import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { getDb, resetDbSingleton } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { getRuntimeConfig, setRuntimeConfigSetting } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import { GET as healthGet } from "@/app/api/health/route";
import { GET as configGet } from "@/app/api/config/route";
import { GET as manifestGet } from "@/app/manifest.webmanifest/route";
import { GET as loginGet } from "@/app/api/auth/login/route";
import { GET as callbackGet } from "@/app/api/auth/callback/route";
import { GET as meGet } from "@/app/api/me/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from "@/lib/auth/csrf";

describe("Phase 0 Foundation Integration Tests", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.DATABASE_URL || "pglite://memory";
    process.env.SESSION_SECRET =
      process.env.SESSION_SECRET || "integration-test-secret-32-chars-minimum-1234";
    process.env.AUTH_PROVIDER = "mock";
    process.env.APP_URL = "http://localhost:3000";

    await resetDbSingleton();
    const db = getDb();
    const firstRun = await runMigrations(db);
    expect(firstRun.applied.length).toBeGreaterThanOrEqual(0);
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("runs database migrations idempotently", async () => {
    const db = getDb();
    const secondRun = await runMigrations(db);
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toContain("0001_phase0_foundation.sql");
  });

  it("serves healthy status, config, and institution-branded PWA manifest", async () => {
    const healthRes = await healthGet();
    expect(healthRes.status).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe("ok");
    expect(health.checks.database.status).toBe("ok");

    const cfgRes = await configGet();
    expect(cfgRes.status).toBe(200);
    const cfg = await cfgRes.json();
    expect(cfg.branding.name).toBe("Trinity University");
    expect(cfg.runtime.ELIGIBILITY_THRESHOLD_PCT).toBe(75);

    const manifestRes = await manifestGet();
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("content-type")).toContain("application/manifest+json");
    const manifest = await manifestRes.json();
    expect(manifest.name).toContain("Trinity University");
    expect(manifest.display).toBe("standalone");
  });

  it("completes Mock SSO login -> /api/me -> CSRF-protected logout and writes audit entries", async () => {
    // 1. Unauthenticated /api/me returns 401 with machine-readable code
    const unauthMe = await meGet(new NextRequest("http://localhost:3000/api/me"));
    expect(unauthMe.status).toBe(401);
    const unauthBody = await unauthMe.json();
    expect(unauthBody.error.code).toBe("UNAUTHENTICATED");

    // 2. Initiate login -> redirects to Mock SSO with signed state
    const loginRes = await loginGet(
      new NextRequest("http://localhost:3000/api/auth/login?returnTo=/"),
    );
    expect(loginRes.status).toBe(302);
    const location = loginRes.headers.get("location");
    expect(location).toContain("/auth/mock-sso?state=");
    const state = new URL(location!).searchParams.get("state");
    expect(state).toBeTruthy();

    // 3. Complete Mock SSO callback as a Trinity student
    const callbackRes = await callbackGet(
      new NextRequest(
        `http://localhost:3000/api/auth/callback?state=${encodeURIComponent(state!)}&identity=tu-portal-stu-001`,
      ),
    );
    expect(callbackRes.status).toBe(302);
    const sessionCookie = callbackRes.cookies.get(SESSION_COOKIE_NAME)?.value;
    const csrfCookie = callbackRes.cookies.get(CSRF_COOKIE_NAME)?.value;
    expect(sessionCookie).toBeTruthy();
    expect(csrfCookie).toBeTruthy();

    // 4. Call /api/me with session cookie
    const cookieHeader = `${SESSION_COOKIE_NAME}=${sessionCookie}; ${CSRF_COOKIE_NAME}=${csrfCookie}`;
    const meRes = await meGet(
      new NextRequest("http://localhost:3000/api/me", {
        headers: { cookie: cookieHeader },
      }),
    );
    expect(meRes.status).toBe(200);
    const meBody = await meRes.json();
    expect(meBody.user.matricOrStaffNo).toBe("TU/2023/CSC/0042");
    expect(meBody.user.role).toBe("student");

    // 5. Logout without CSRF header must fail with 403 CSRF_INVALID
    const badLogout = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { cookie: cookieHeader },
      }),
    );
    expect(badLogout.status).toBe(403);
    const badLogoutBody = await badLogout.json();
    expect(badLogoutBody.error.code).toBe("CSRF_INVALID");

    // 6. Logout with matching CSRF header succeeds and writes auth.logout audit entry
    const goodLogout = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: {
          cookie: cookieHeader,
          [CSRF_HEADER_NAME]: csrfCookie!,
        },
      }),
    );
    expect(goodLogout.status).toBe(200);

    // 7. Verify both auth.login and auth.logout entries exist in audit_log
    const db = getDb();
    const auditRows = await db.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE actor_id = $1 ORDER BY at ASC",
      [meBody.user.id],
    );
    const actions = auditRows.rows.map((r) => r.action);
    expect(actions).toContain("auth.login");
    expect(actions).toContain("auth.logout");
  });

  it("enforces append-only immutability on audit_log via PostgreSQL trigger", async () => {
    const db = getDb();
    const inserted = await writeAuditLog(db, {
      action: "phase0.immutability_check",
      entityType: "system",
      entityId: "audit-test-1",
      after: { ok: true, token: "should-be-redacted" },
      ip: "127.0.0.1",
    });

    expect(inserted.after).toEqual({ ok: true, token: "[REDACTED]" });

    await expect(
      db.query("UPDATE audit_log SET action = 'tampered' WHERE id = $1", [inserted.id]),
    ).rejects.toThrow(/append-only/i);

    await expect(
      db.query("DELETE FROM audit_log WHERE id = $1", [inserted.id]),
    ).rejects.toThrow(/append-only/i);
  });

  it("merges global and scoped config_settings overrides over Section 13 defaults", async () => {
    const db = getDb();
    await setRuntimeConfigSetting(db, {
      key: "SCAN_WINDOW_MIN",
      value: 60,
      scope: "global",
    });
    await setRuntimeConfigSetting(db, {
      key: "SCAN_WINDOW_MIN",
      value: 30,
      scope: "venue:hall-a",
    });

    const globalCfg = await getRuntimeConfig(db, "global");
    expect(globalCfg.SCAN_WINDOW_MIN).toBe(60);

    const venueCfg = await getRuntimeConfig(db, "venue:hall-a");
    expect(venueCfg.SCAN_WINDOW_MIN).toBe(30);
  });
});
