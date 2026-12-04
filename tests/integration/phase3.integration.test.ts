import path from "path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { getDb, resetDbSingleton } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { CSRF_COOKIE_NAME, generateCsrfToken } from "@/lib/auth/csrf";
import type { AuthenticatedUser, UserRole } from "@/lib/auth/types";
import {
  closeClassSession,
  generateSessionsForDateRange,
  openClassSession,
} from "@/lib/sessions/service";
import { institutionLocalToUtc } from "@/lib/sessions/state-machine";
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { verifyQrToken } from "@/lib/qr/tokens";

import { GET as qrTokenGet } from "@/app/api/sessions/[id]/qr-token/route";
import { GET as qrStreamGet } from "@/app/api/sessions/[id]/qr-stream/route";

function makeAuthedGet(url: string, user: AuthenticatedUser): NextRequest {
  const sessionToken = createSessionToken(user);
  const csrfToken = generateCsrfToken();
  return new NextRequest(url, {
    method: "GET",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    },
  });
}

describe("Phase 3 QR Protocol & SSE Stream Integration Tests", () => {
  let cscLeadLecturer: AuthenticatedUser;
  let cscCoLecturer: AuthenticatedUser;
  let busLecturer: AuthenticatedUser;
  let studentUser: AuthenticatedUser;
  let csc201SessionId: string;
  let scheduledOnlySessionId: string;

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

    cscLeadLecturer = await loadUser("TU/STAFF/CSC/014");
    cscCoLecturer = await loadUser("TU/STAFF/CSC/019");
    busLecturer = await loadUser("TU/STAFF/BUS/012");
    studentUser = await loadUser("TU/2023/CSC/0042");

    await generateSessionsForDateRange(db, {
      fromDate: "2026-10-05",
      toDate: "2026-10-09",
    });

    csc201SessionId = (
      await db.query<{ id: string }>(
        `SELECT cs.id FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC201' AND cs.session_date = '2026-10-06'`,
      )
    ).rows[0]!.id;

    scheduledOnlySessionId = (
      await db.query<{ id: string }>(
        `SELECT cs.id FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC101' AND cs.session_date = '2026-10-05'`,
      )
    ).rows[0]!.id;

    await openClassSession(db, {
      sessionId: csc201SessionId,
      actor: cscLeadLecturer,
      ip: "10.20.2.10",
      now: institutionLocalToUtc("2026-10-06", "10:00"),
    });
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("issues verifiable rotating tokens via polling fallback and increments qr_tokens_issued without leaking session_secret", async () => {
    const db = getDb();

    // Team-teaching co-lecturer is allowed to display QR
    const res = await qrTokenGet(
      makeAuthedGet(
        `http://localhost:3000/api/sessions/${csc201SessionId}/qr-token`,
        cscCoLecturer,
      ),
      { params: Promise.resolve({ id: csc201SessionId }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");

    const body = await res.json();
    expect(body.sessionId).toBe(csc201SessionId);
    expect(body.token.startsWith("TU1.")).toBe(true);
    expect(body.session_secret).toBeUndefined();
    expect(body.qrTokensIssued).toBeGreaterThanOrEqual(1);

    // Verify token cryptographically against server-held session_secret
    const secretRow = (
      await db.query<{ session_secret: string }>(
        "SELECT session_secret FROM class_sessions WHERE id = $1",
        [csc201SessionId],
      )
    ).rows[0]!;

    const check = verifyQrToken({
      payload: body.token,
      expectedSessionId: csc201SessionId,
      sessionSecret: secretRow.session_secret,
      ttlSeconds: body.ttlSeconds,
      nowMs: Date.parse(body.serverTimeUtc),
    });
    expect(check.valid).toBe(true);

    // Issuing tokens across consecutive TTL buckets rotates the token and expires the old one after 2 buckets
    const snapA = await issueSessionQrSnapshot(db, {
      sessionId: csc201SessionId,
      user: cscLeadLecturer,
      nowMs: 1_760_000_000_000,
    });
    const snapB = await issueSessionQrSnapshot(db, {
      sessionId: csc201SessionId,
      user: cscLeadLecturer,
      nowMs: 1_760_000_000_000 + snapA.ttlSeconds * 1000,
    });
    expect(snapA.bucket).not.toBe(snapB.bucket);
    expect(snapA.token).not.toBe(snapB.token);

    const expiredCheck = verifyQrToken({
      payload: snapA.token,
      expectedSessionId: csc201SessionId,
      sessionSecret: secretRow.session_secret,
      ttlSeconds: snapA.ttlSeconds,
      nowMs: 1_760_000_000_000 + snapA.ttlSeconds * 2 * 1000,
    });
    expect(expiredCheck.valid).toBe(false);
    if (!expiredCheck.valid) expect(expiredCheck.code).toBe("TOKEN_EXPIRED");
  });

  it("streams SSE token events cleanly over text/event-stream", async () => {
    const res = await qrStreamGet(
      makeAuthedGet(
        `http://localhost:3000/api/sessions/${csc201SessionId}/qr-stream?maxEvents=1`,
        cscLeadLecturer,
      ),
      { params: Promise.resolve({ id: csc201SessionId }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const text = await res.text();
    expect(text).toContain("event: token");
    expect(text).toContain(`"sessionId":"${csc201SessionId}"`);
    expect(text).toContain("TU1.");
    expect(text).not.toContain("session_secret");
  });

  it("enforces strict RBAC and rejects non-open or closed sessions with 409 SESSION_CLOSED", async () => {
    const db = getDb();

    // Student blocked -> 403
    const stuRes = await qrTokenGet(
      makeAuthedGet(`http://localhost:3000/api/sessions/${csc201SessionId}/qr-token`, studentUser),
      { params: Promise.resolve({ id: csc201SessionId }) },
    );
    expect(stuRes.status).toBe(403);

    // Cross-lecturer (BUS lecturer) blocked from CSC201 stream -> 403
    const crossRes = await qrStreamGet(
      makeAuthedGet(
        `http://localhost:3000/api/sessions/${csc201SessionId}/qr-stream?maxEvents=1`,
        busLecturer,
      ),
      { params: Promise.resolve({ id: csc201SessionId }) },
    );
    expect(crossRes.status).toBe(403);

    // Scheduled (not yet opened) session -> 409 SESSION_CLOSED
    const schedRes = await qrTokenGet(
      makeAuthedGet(
        `http://localhost:3000/api/sessions/${scheduledOnlySessionId}/qr-token`,
        cscLeadLecturer,
      ),
      { params: Promise.resolve({ id: scheduledOnlySessionId }) },
    );
    expect(schedRes.status).toBe(409);
    expect((await schedRes.json()).error.code).toBe("SESSION_CLOSED");

    // Once CSC201 is closed, polling & SSE both reject with 409 SESSION_CLOSED
    await closeClassSession(db, {
      sessionId: csc201SessionId,
      actor: cscLeadLecturer,
      ip: "127.0.0.1",
    });

    const closedRes = await qrTokenGet(
      makeAuthedGet(
        `http://localhost:3000/api/sessions/${csc201SessionId}/qr-token`,
        cscLeadLecturer,
      ),
      { params: Promise.resolve({ id: csc201SessionId }) },
    );
    expect(closedRes.status).toBe(409);
    expect((await closedRes.json()).error.code).toBe("SESSION_CLOSED");
  });
});
