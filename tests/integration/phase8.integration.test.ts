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
import {
  cancelClassSession,
  closeClassSession,
  generateSessionsForDateRange,
  openClassSession,
} from "@/lib/sessions/service";
import { setRuntimeConfigSetting } from "@/lib/config/service";
import { runEarlyWarningSweep } from "@/lib/notifications/service";
import type { EmailMessage, EmailProvider } from "@/lib/notifications/types";

import { GET as eligibilityGet } from "@/app/api/reports/eligibility/route";
import { GET as accountabilityGet } from "@/app/api/reports/lecturer-accountability/route";
import { GET as auditLogGet } from "@/app/api/audit-log/route";
import { GET as notificationsGet } from "@/app/api/notifications/route";
import { POST as notificationReadPost } from "@/app/api/notifications/[id]/read/route";
import { POST as earlyWarningPost } from "@/app/api/notifications/early-warning/route";

function makeAuthedRequest(
  url: string,
  user: AuthenticatedUser,
  init?: { method?: string; body?: unknown },
): NextRequest {
  const sessionToken = createSessionToken(user);
  const csrfToken = generateCsrfToken();
  const headers: Record<string, string> = {
    cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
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

describe("Phase 8 Dashboards, Reconciliation, CSV Export & Notifications Integration Tests", () => {
  let adminUser: AuthenticatedUser;
  let auditorUser: AuthenticatedUser;
  let cscLecturer: AuthenticatedUser;
  let cscHod: AuthenticatedUser;
  let busHod: AuthenticatedUser;
  let stu1: AuthenticatedUser;
  let stu2: AuthenticatedUser;
  let stu3: AuthenticatedUser;
  let csc301OfferingId: string;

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
    auditorUser = await loadUser("TU/STAFF/AUD/001");
    cscLecturer = await loadUser("TU/STAFF/CSC/014");
    cscHod = await loadUser("TU/STAFF/CSC/002");
    busHod = await loadUser("TU/STAFF/BUS/001");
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

    await generateSessionsForDateRange(db, { fromDate: "2026-10-05", toDate: "2026-11-08" });

    const sessRows = await db.query<{ id: string; offering_id: string; scheduled_start: string }>(
      `SELECT cs.id, cs.offering_id, cs.scheduled_start::text AS scheduled_start
         FROM class_sessions cs
         JOIN course_offerings co ON co.id = cs.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301'
        ORDER BY cs.session_date ASC`,
    );
    const sessions = sessRows.rows;
    csc301OfferingId = sessions[0]!.offering_id;

    // Session 0: held (closed), opened +4m after scheduled_start (punctual)
    const s0Start = new Date(sessions[0]!.scheduled_start);
    await openClassSession(db, {
      sessionId: sessions[0]!.id,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now: new Date(s0Start.getTime() + 4 * 60_000),
    });
    await closeClassSession(db, {
      sessionId: sessions[0]!.id,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now: new Date(s0Start.getTime() + 120 * 60_000),
    });

    // Session 1: held (closed), opened +18m after scheduled_start (delayed)
    const s1Start = new Date(sessions[1]!.scheduled_start);
    await openClassSession(db, {
      sessionId: sessions[1]!.id,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now: new Date(s1Start.getTime() + 18 * 60_000),
    });
    await closeClassSession(db, {
      sessionId: sessions[1]!.id,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now: new Date(s1Start.getTime() + 120 * 60_000),
    });

    // Session 2: held (open), opened +2m after start but flagged unauthorised for metrics check
    const s2Start = new Date(sessions[2]!.scheduled_start);
    await openClassSession(db, {
      sessionId: sessions[2]!.id,
      actor: cscLecturer,
      ip: "10.20.3.10",
      now: new Date(s2Start.getTime() + 2 * 60_000),
    });
    await db.query("UPDATE class_sessions SET authorised = FALSE WHERE id = $1", [sessions[2]!.id]);

    // Session 3: CANCELLED (public_holiday) -> MUST be excluded from student & lecturer denominators
    await cancelClassSession(db, {
      sessionId: sessions[3]!.id,
      reasonCode: "public_holiday",
      note: "National holiday",
      actor: adminUser,
      ip: "127.0.0.1",
    });

    // Session 4: MISSED
    await db.query("UPDATE class_sessions SET state = 'missed' WHERE id = $1", [sessions[4]!.id]);

    // Seed exact attendance records across the 3 held sessions (0, 1, 2):
    // stu1: present(0), present(1), late(2) => 3/3 = 100%
    // stu2: present(0), present(1)          => 2/3 = 66.7% (ineligible & at risk)
    // stu3: present(0)                      => 1/3 = 33.3% (ineligible & at risk)
    const seedAtt = async (sessionId: string, studentId: string, status: string) => {
      await db.query(
        `INSERT INTO attendance_records (class_session_id, student_id, status, proximity_confidence, verification_method)
         VALUES ($1, $2, $3, 'high', 'scan')`,
        [sessionId, studentId, status],
      );
    };

    await seedAtt(sessions[0]!.id, stu1.id, "present");
    await seedAtt(sessions[1]!.id, stu1.id, "present");
    await seedAtt(sessions[2]!.id, stu1.id, "late");

    await seedAtt(sessions[0]!.id, stu2.id, "present");
    await seedAtt(sessions[1]!.id, stu2.id, "present");

    await seedAtt(sessions[0]!.id, stu3.id, "present");
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("reconciles student eligibility & lecturer accountability reports (JSON & CSV) with raw records and excludes cancelled sessions", async () => {
    // 1. Eligibility JSON for CSC301
    const elRes = await eligibilityGet(
      makeAuthedRequest(
        `http://localhost:3000/api/reports/eligibility?offeringId=${csc301OfferingId}`,
        cscHod,
      ),
    );
    expect(elRes.status).toBe(200);
    const elBody = await elRes.json();
    expect(elBody.rows).toHaveLength(11); // 11 CSC 300L students

    const row1 = elBody.rows.find((r: { studentId: string }) => r.studentId === stu1.id);
    const row2 = elBody.rows.find((r: { studentId: string }) => r.studentId === stu2.id);
    const row3 = elBody.rows.find((r: { studentId: string }) => r.studentId === stu3.id);

    expect(row1).toMatchObject({
      heldSessions: 3, // cancelled session excluded!
      cancelledSessions: 1,
      presentCount: 2,
      lateCount: 1,
      attendedCount: 3,
      attendancePct: 100,
      eligible: true,
      atRisk: false,
    });
    expect(row2).toMatchObject({
      heldSessions: 3,
      attendedCount: 2,
      attendancePct: 66.7,
      eligible: false,
      atRisk: true,
    });
    expect(row3).toMatchObject({
      heldSessions: 3,
      attendedCount: 1,
      attendancePct: 33.3,
      eligible: false,
      atRisk: true,
    });

    // 2. Eligibility CSV export contains exact reconciled rows
    const csvRes = await eligibilityGet(
      makeAuthedRequest(
        `http://localhost:3000/api/reports/eligibility?offeringId=${csc301OfferingId}&format=csv`,
        cscHod,
      ),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await csvRes.text();
    expect(csvText).toContain("Matric No,Student Name");
    expect(csvText).toContain("TU/2023/CSC/0042");
    expect(csvText).toContain(",3,1,2,1,0,3,100,YES,NO");

    // 3. Lecturer accountability report reconciles exact session counts & punctuality
    const accRes = await accountabilityGet(
      makeAuthedRequest("http://localhost:3000/api/reports/lecturer-accountability", cscHod),
    );
    expect(accRes.status).toBe(200);
    const accBody = await accRes.json();
    const csc301Acc = accBody.rows.find(
      (r: { courseCode: string }) => r.courseCode === "CSC301",
    );
    expect(csc301Acc).toMatchObject({
      heldSessions: 3,
      missedSessions: 1,
      cancelledSessions: 1,
      unauthorisedSessions: 1,
      expectedSessions: 4, // 3 held + 1 missed (cancelled excluded)
      heldVsScheduledPct: 75,
      avgOpenDelayMin: 8, // (4 + 18 + 2) / 3 = 8.0
      punctualStartPct: 66.7, // 2 of 3 <= 10 min
    });

    // 4. Accountability CSV export works cleanly
    const accCsvRes = await accountabilityGet(
      makeAuthedRequest(
        "http://localhost:3000/api/reports/lecturer-accountability?format=csv",
        cscHod,
      ),
    );
    expect(accCsvRes.status).toBe(200);
    expect(await accCsvRes.text()).toContain("CSC301");

    // 5. Toggling LATE_COUNTS_FULLY=false updates stu1 from 100% -> 66.7%
    const db = getDb();
    await setRuntimeConfigSetting(db, { key: "LATE_COUNTS_FULLY", value: false });
    const strictEl = await (
      await eligibilityGet(
        makeAuthedRequest(
          `http://localhost:3000/api/reports/eligibility?offeringId=${csc301OfferingId}`,
          cscHod,
        ),
      )
    ).json();
    const strictRow1 = strictEl.rows.find((r: { studentId: string }) => r.studentId === stu1.id);
    expect(strictRow1.attendancePct).toBe(66.7);
    expect(strictRow1.eligible).toBe(false);
    // Restore default
    await setRuntimeConfigSetting(db, { key: "LATE_COUNTS_FULLY", value: true });
  });

  it("dispatches deduplicated early-warning in-app + email notices and supports notification read state", async () => {
    const db = getDb();
    const sentEmails: EmailMessage[] = [];
    const mockEmailProvider: EmailProvider = {
      providerName: "test_email_capture",
      async sendEmail(msg) {
        sentEmails.push(msg);
        return { delivered: true, messageId: `test-${sentEmails.length}` };
      },
    };

    // First sweep notifies at-risk CSC301 students (10 of 11 — everyone except stu1 at 100%!)
    const sweep1 = await runEarlyWarningSweep(db, {
      actor: cscHod,
      ip: "127.0.0.1",
      emailProvider: mockEmailProvider,
    });
    expect(sweep1.atRiskCount).toBe(10);
    expect(sweep1.noticesSent).toBe(10);
    expect(sweep1.skippedDuplicates).toBe(0);
    expect(sentEmails.some((e) => e.to === stu1.email)).toBe(false);
    expect(sentEmails.some((e) => e.to === stu2.email && e.subject.includes("CSC301"))).toBe(true);

    // Second sweep immediately afterward skips all 10 as duplicates
    const sweep2 = await runEarlyWarningSweep(db, {
      actor: cscHod,
      ip: "127.0.0.1",
      emailProvider: mockEmailProvider,
    });
    expect(sweep2.noticesSent).toBe(0);
    expect(sweep2.skippedDuplicates).toBe(10);

    // Student 2 fetches notifications & marks unread notice as read
    const notifRes = await notificationsGet(
      makeAuthedRequest("http://localhost:3000/api/notifications", stu2),
    );
    expect(notifRes.status).toBe(200);
    const notifBody = await notifRes.json();
    expect(notifBody.unreadCount).toBeGreaterThanOrEqual(1);
    const warnNotif = notifBody.notifications.find(
      (n: { type: string }) => n.type === "attendance.early_warning",
    );
    expect(warnNotif).toBeTruthy();

    const readRes = await notificationReadPost(
      makeAuthedRequest(`http://localhost:3000/api/notifications/${warnNotif.id}/read`, stu2, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: warnNotif.id }) },
    );
    expect(readRes.status).toBe(200);
  });

  it("enforces strict RBAC on reports, early-warning trigger, and audit-log endpoints", async () => {
    // Student blocked from bulk eligibility report and audit log
    expect(
      (await eligibilityGet(makeAuthedRequest("http://localhost:3000/api/reports/eligibility", stu1)))
        .status,
    ).toBe(403);
    expect(
      (await auditLogGet(makeAuthedRequest("http://localhost:3000/api/audit-log", stu1))).status,
    ).toBe(403);

    // BUS HOD sees zero CSC301 rows and cannot read global audit log
    const busEl = await (
      await eligibilityGet(
        makeAuthedRequest(
          `http://localhost:3000/api/reports/eligibility?offeringId=${csc301OfferingId}`,
          busHod,
        ),
      )
    ).json();
    expect(busEl.rows).toHaveLength(0);

    expect(
      (await auditLogGet(makeAuthedRequest("http://localhost:3000/api/audit-log", busHod))).status,
    ).toBe(403);

    // Auditor can read audit-log & reports, CANNOT trigger early-warning writes
    const audAudit = await auditLogGet(
      makeAuthedRequest("http://localhost:3000/api/audit-log?limit=20", auditorUser),
    );
    expect(audAudit.status).toBe(200);
    const audBody = await audAudit.json();
    expect(audBody.entries.length).toBeGreaterThan(0);

    const audWarn = await earlyWarningPost(
      makeAuthedRequest("http://localhost:3000/api/notifications/early-warning", auditorUser, {
        method: "POST",
        body: {},
      }),
    );
    expect(audWarn.status).toBe(403);
  });
});
