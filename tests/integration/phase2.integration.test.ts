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
import { institutionLocalToUtc } from "@/lib/sessions/state-machine";
import {
  closeClassSession,
  openClassSession,
  runSessionSweep,
} from "@/lib/sessions/service";

import { POST as generateSessionsPost } from "@/app/api/sessions/generate/route";
import { GET as lecturerTodayGet } from "@/app/api/lecturer/today/route";
import { GET as lecturerTimetableGet } from "@/app/api/lecturer/timetable/route";
import { POST as adhocPost } from "@/app/api/sessions/adhoc/route";
import { POST as openPost } from "@/app/api/sessions/[id]/open/route";
import { POST as closePost } from "@/app/api/sessions/[id]/close/route";
import { POST as cancelPost } from "@/app/api/sessions/[id]/cancel/route";
import { GET as rescheduleGet, POST as reschedulePost } from "@/app/api/reschedule-requests/route";
import { POST as rescheduleDecisionPost } from "@/app/api/reschedule-requests/[id]/decision/route";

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

describe("Phase 2 Session Lifecycle Integration Tests", () => {
  let adminUser: AuthenticatedUser;
  let cscLeadLecturer: AuthenticatedUser;
  let cscCoLecturer: AuthenticatedUser;
  let busLecturer: AuthenticatedUser;
  let cscHod: AuthenticatedUser;
  let busHod: AuthenticatedUser;

  async function loadUserByStaffNo(staffNo: string): Promise<AuthenticatedUser> {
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
    }>("SELECT * FROM users WHERE matric_or_staff_no = $1", [staffNo]);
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

    adminUser = await loadUserByStaffNo("TU/STAFF/REG/001");
    cscLeadLecturer = await loadUserByStaffNo("TU/STAFF/CSC/014");
    cscCoLecturer = await loadUserByStaffNo("TU/STAFF/CSC/019");
    busLecturer = await loadUserByStaffNo("TU/STAFF/BUS/012");
    cscHod = await loadUserByStaffNo("TU/STAFF/CSC/002");
    busHod = await loadUserByStaffNo("TU/STAFF/BUS/001");
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("generates class sessions from timetable slots idempotently and exposes lecturer today/timetable views without leaking session_secret", async () => {
    // 2026-10-05 (Mon) to 2026-10-09 (Fri) -> 11 weekly slots = 11 sessions
    const gen1 = await generateSessionsPost(
      makeAuthedRequest("http://localhost:3000/api/sessions/generate", adminUser, {
        method: "POST",
        body: { fromDate: "2026-10-05", toDate: "2026-10-09" },
      }),
    );
    expect(gen1.status).toBe(201);
    const body1 = await gen1.json();
    expect(body1.createdCount).toBe(11);

    // Second run for same dates must skip all 11
    const gen2 = await generateSessionsPost(
      makeAuthedRequest("http://localhost:3000/api/sessions/generate", adminUser, {
        method: "POST",
        body: { fromDate: "2026-10-05", toDate: "2026-10-09" },
      }),
    );
    const body2 = await gen2.json();
    expect(body2.createdCount).toBe(0);
    expect(body2.skippedCount).toBe(11);

    // Lecturer today view (Mon 2026-10-05): Dr. Balogun has CSC101 only
    const todayRes = await lecturerTodayGet(
      makeAuthedRequest(
        "http://localhost:3000/api/lecturer/today?date=2026-10-05",
        cscLeadLecturer,
      ),
    );
    expect(todayRes.status).toBe(200);
    const today = await todayRes.json();
    expect(today.sessions).toHaveLength(1);
    expect(today.sessions[0].course_code).toBe("CSC101");
    expect(today.sessions[0].session_secret).toBeUndefined(); // MUST NEVER leak

    // Team-teaching co-lecturer sees CSC201 on Tue 2026-10-06 via offering_lecturers
    const coTodayRes = await lecturerTodayGet(
      makeAuthedRequest(
        "http://localhost:3000/api/lecturer/today?date=2026-10-06",
        cscCoLecturer,
      ),
    );
    const coToday = await coTodayRes.json();
    expect(coToday.sessions.map((s: { course_code: string }) => s.course_code)).toContain("CSC201");

    // Lecturer timetable returns recurring slots & sessions
    const ttRes = await lecturerTimetableGet(
      makeAuthedRequest("http://localhost:3000/api/lecturer/timetable", cscLeadLecturer),
    );
    expect(ttRes.status).toBe(200);
    const tt = await ttRes.json();
    expect(tt.slots.length).toBeGreaterThanOrEqual(3);
  });

  it("enforces open window, team-teaching single-open rule, close with topic note, and rejects invalid transitions and cross-lecturer access", async () => {
    const db = getDb();
    const csc201 = (
      await db.query<{ id: string; scheduled_start: string }>(
        `SELECT cs.id, cs.scheduled_start::text AS scheduled_start
           FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC201' AND cs.session_date = '2026-10-06'`,
      )
    ).rows[0]!;

    // Cross-lecturer (BUS lecturer) cannot open CSC201 -> 403
    const crossRes = await openPost(
      makeAuthedRequest(`http://localhost:3000/api/sessions/${csc201.id}/open`, busLecturer, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: csc201.id }) },
    );
    expect(crossRes.status).toBe(403);

    // Co-lecturer opens CSC201 inside the open window (09:55 Lagos = 5m before 10:00)
    const opened = await openClassSession(db, {
      sessionId: csc201.id,
      actor: cscCoLecturer,
      ip: "10.20.2.15",
      now: institutionLocalToUtc("2026-10-06", "09:55"),
    });
    expect(opened.state).toBe("open");
    expect(opened.authorised).toBe(true);

    // Lead lecturer trying to open the same already-open slot gets 409 INVALID_STATE_TRANSITION
    const dupOpen = await openPost(
      makeAuthedRequest(`http://localhost:3000/api/sessions/${csc201.id}/open`, cscLeadLecturer, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: csc201.id }) },
    );
    expect(dupOpen.status).toBe(409);

    // Close session with lecture topic note
    const closeRes = await closePost(
      makeAuthedRequest(`http://localhost:3000/api/sessions/${csc201.id}/close`, cscCoLecturer, {
        method: "POST",
        body: { note: "Trees, Heaps, and Priority Queues" },
      }),
      { params: Promise.resolve({ id: csc201.id }) },
    );
    expect(closeRes.status).toBe(200);
    const closedBody = await closeRes.json();
    expect(closedBody.session.state).toBe("closed");
    expect(closedBody.session.note).toBe("Trees, Heaps, and Priority Queues");

    // Re-opening a closed session must be rejected (409)
    const reopen = await openPost(
      makeAuthedRequest(`http://localhost:3000/api/sessions/${csc201.id}/open`, cscCoLecturer, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: csc201.id }) },
    );
    expect(reopen.status).toBe(409);

    // Audit trail recorded both session.open and session.close
    const audits = await db.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY at ASC",
      [csc201.id],
    );
    expect(audits.rows.map((r) => r.action)).toEqual(["session.open", "session.close"]);
  });

  it("flags unauthorised timing and ad-hoc unscheduled sessions and notifies the department HOD", async () => {
    const db = getDb();
    const csc301 = (
      await db.query<{ id: string; offering_id: string; venue_id: string }>(
        `SELECT cs.id, cs.offering_id, cs.venue_id
           FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC301' AND cs.session_date = '2026-10-07'`,
      )
    ).rows[0]!;

    // Trying to open 3 hours early without forceUnauthorised -> rejected OUTSIDE_OPEN_WINDOW
    await expect(
      openClassSession(db, {
        sessionId: csc301.id,
        actor: cscLeadLecturer,
        ip: "10.20.3.10",
        now: institutionLocalToUtc("2026-10-07", "06:00"),
      }),
    ).rejects.toMatchObject({ code: "OUTSIDE_OPEN_WINDOW" });

    // Forcing open outside approved timing flags authorised=false and alerts CSC HOD
    const unauthOpen = await openClassSession(db, {
      sessionId: csc301.id,
      actor: cscLeadLecturer,
      ip: "10.20.3.10",
      now: institutionLocalToUtc("2026-10-07", "06:00"),
      forceUnauthorised: true,
    });
    expect(unauthOpen.authorised).toBe(false);
    expect(unauthOpen.unauthorised_reason).toContain("outside_open_window");

    // Ad-hoc unscheduled session also flags authorised=false and notifies HOD
    const adhocRes = await adhocPost(
      makeAuthedRequest("http://localhost:3000/api/sessions/adhoc", cscLeadLecturer, {
        method: "POST",
        body: {
          offering_id: csc301.offering_id,
          venue_id: csc301.venue_id,
          duration_minutes: 60,
          note: "Impromptu tutorial",
        },
      }),
    );
    expect(adhocRes.status).toBe(201);
    const adhocBody = await adhocRes.json();
    expect(adhocBody.session.authorised).toBe(false);
    expect(adhocBody.flaggedUnauthorised).toBe(true);

    const hodAlerts = await db.query<{ type: string }>(
      "SELECT type FROM notifications WHERE user_id = $1 AND type = 'session.unauthorised_opened'",
      [cscHod.id],
    );
    expect(hodAlerts.rows.length).toBeGreaterThanOrEqual(2);

    // Cleanly close CSC301 and adhoc session so they don't interfere with later clash checks
    await closeClassSession(db, {
      sessionId: csc301.id,
      actor: cscLeadLecturer,
      ip: "127.0.0.1",
      now: institutionLocalToUtc("2026-10-07", "07:00"),
    });
    await closeClassSession(db, {
      sessionId: adhocBody.session.id,
      actor: cscLeadLecturer,
      ip: "127.0.0.1",
    });
  });

  it("enforces restricted windows, venue clashes, student clashes, and HOD department approval on reschedule requests", async () => {
    const db = getDb();
    const csc101 = (
      await db.query<{ id: string; venue_id: string }>(
        `SELECT cs.id, cs.venue_id
           FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC101' AND cs.session_date = '2026-10-05'`,
      )
    ).rows[0]!;

    const hallA = (
      await db.query<{ id: string }>("SELECT id FROM venues WHERE name = 'Main Auditorium (Hall A)'")
    ).rows[0]!;
    const lab1 = (
      await db.query<{ id: string }>("SELECT id FROM venues WHERE name = 'ICT Lab 1'")
    ).rows[0]!;

    // 1. Restricted evening window (18:30-20:00 Lagos) -> 400 RESTRICTED_WINDOW
    const eveningRes = await reschedulePost(
      makeAuthedRequest("http://localhost:3000/api/reschedule-requests", cscLeadLecturer, {
        method: "POST",
        body: {
          class_session_id: csc101.id,
          new_start: "2026-10-06T18:30:00+01:00",
          new_end: "2026-10-06T20:00:00+01:00",
          new_venue_id: lab1.id,
          reason: "Evening make-up lecture",
        },
      }),
    );
    expect(eveningRes.status).toBe(400);
    expect((await eveningRes.json()).error.code).toBe("RESTRICTED_WINDOW");

    // 2. Restricted Wednesday sports window (2026-10-07 15:30-17:00 Lagos) -> 400 RESTRICTED_WINDOW
    const sportsRes = await reschedulePost(
      makeAuthedRequest("http://localhost:3000/api/reschedule-requests", cscLeadLecturer, {
        method: "POST",
        body: {
          class_session_id: csc101.id,
          new_start: "2026-10-07T15:30:00+01:00",
          new_end: "2026-10-07T17:00:00+01:00",
          new_venue_id: lab1.id,
          reason: "Wednesday afternoon shift",
        },
      }),
    );
    expect(sportsRes.status).toBe(400);
    expect((await sportsRes.json()).error.code).toBe("RESTRICTED_WINDOW");

    // 3. Venue conflict: Hall A is booked by GST101 on Mon 2026-10-05 08:00-10:00 -> 409 VENUE_CONFLICT
    const venueConflict = await reschedulePost(
      makeAuthedRequest("http://localhost:3000/api/reschedule-requests", cscLeadLecturer, {
        method: "POST",
        body: {
          class_session_id: csc101.id,
          new_start: "2026-10-05T08:00:00+01:00",
          new_end: "2026-10-05T10:00:00+01:00",
          new_venue_id: hallA.id,
          reason: "Move earlier to Hall A",
        },
      }),
    );
    expect(venueConflict.status).toBe(409);
    expect((await venueConflict.json()).error.code).toBe("VENUE_CONFLICT");

    // 4. Student clash: Lab 1 is free on Mon 08:00-10:00, BUT all 11 100L CSC students are in GST101 -> 409 STUDENT_CLASH
    const studentClash = await reschedulePost(
      makeAuthedRequest("http://localhost:3000/api/reschedule-requests", cscLeadLecturer, {
        method: "POST",
        body: {
          class_session_id: csc101.id,
          new_start: "2026-10-05T08:00:00+01:00",
          new_end: "2026-10-05T10:00:00+01:00",
          new_venue_id: lab1.id,
          reason: "Move earlier to Lab 1",
        },
      }),
    );
    expect(studentClash.status).toBe(409);
    const clashBody = await studentClash.json();
    expect(clashBody.error.code).toBe("STUDENT_CLASH");
    expect(clashBody.error.details.clashingCourse).toBe("GST101");

    // 5. Valid reschedule: Fri 2026-10-09 13:00-15:00 Lagos in ICT Lab 1 (free venue, no student clash, daytime)
    const submitRes = await reschedulePost(
      makeAuthedRequest("http://localhost:3000/api/reschedule-requests", cscLeadLecturer, {
        method: "POST",
        body: {
          class_session_id: csc101.id,
          new_start: "2026-10-09T13:00:00+01:00",
          new_end: "2026-10-09T15:00:00+01:00",
          new_venue_id: lab1.id,
          reason: "Attending departmental accreditation panel on Monday morning",
        },
      }),
    );
    expect(submitRes.status).toBe(201);
    const reqRecord = (await submitRes.json()).rescheduleRequest;

    // Cross-department HOD (BUS HOD) cannot see or decide CSC's request -> 403
    const busHodList = await rescheduleGet(
      makeAuthedRequest("http://localhost:3000/api/reschedule-requests", busHod),
    );
    const busListBody = await busHodList.json();
    expect(
      busListBody.rescheduleRequests.some((r: { id: string }) => r.id === reqRecord.id),
    ).toBe(false);

    const busHodDecide = await rescheduleDecisionPost(
      makeAuthedRequest(
        `http://localhost:3000/api/reschedule-requests/${reqRecord.id}/decision`,
        busHod,
        { method: "POST", body: { decision: "approved" } },
      ),
      { params: Promise.resolve({ id: reqRecord.id }) },
    );
    expect(busHodDecide.status).toBe(403);

    // CSC HOD approves -> original becomes 'rescheduled', new session spawned, all 13 registered CSC101 students notified
    const approveRes = await rescheduleDecisionPost(
      makeAuthedRequest(
        `http://localhost:3000/api/reschedule-requests/${reqRecord.id}/decision`,
        cscHod,
        {
          method: "POST",
          body: { decision: "approved", decision_note: "Approved for Friday 1pm." },
        },
      ),
      { params: Promise.resolve({ id: reqRecord.id }) },
    );
    expect(approveRes.status).toBe(200);
    const approveBody = await approveRes.json();
    expect(approveBody.request.status).toBe("approved");
    expect(approveBody.spawnedSession.state).toBe("scheduled");
    expect(approveBody.spawnedSession.authorised).toBe(true);
    expect(approveBody.notifiedStudents).toBe(13);

    const origState = (
      await db.query<{ state: string }>("SELECT state FROM class_sessions WHERE id = $1", [
        csc101.id,
      ])
    ).rows[0]!.state;
    expect(origState).toBe("rescheduled");
  });

  it("cancels a session with a reason code and detects missed + overdue open sessions via the scheduled sweep job", async () => {
    const db = getDb();

    // 1. Cancel BUS101 (Tue 2026-10-06) due to lecturer_illness
    const bus101 = (
      await db.query<{ id: string }>(
        `SELECT cs.id FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'BUS101' AND cs.session_date = '2026-10-06'`,
      )
    ).rows[0]!;

    const cancelRes = await cancelPost(
      makeAuthedRequest(`http://localhost:3000/api/sessions/${bus101.id}/cancel`, busLecturer, {
        method: "POST",
        body: { reason_code: "lecturer_illness", note: "Medical leave" },
      }),
      { params: Promise.resolve({ id: bus101.id }) },
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = await cancelRes.json();
    expect(cancelBody.session.state).toBe("cancelled");
    expect(cancelBody.cancellation.reason_code).toBe("lecturer_illness");
    expect(cancelBody.notifiedStudents).toBe(13);

    // 2. Open CSC401 (Thu 2026-10-08 10:00-12:00) and leave it open past auto-close grace period
    const csc401 = (
      await db.query<{ id: string }>(
        `SELECT cs.id FROM class_sessions cs
           JOIN course_offerings co ON co.id = cs.offering_id
           JOIN courses c ON c.id = co.course_id
          WHERE c.code = 'CSC401' AND cs.session_date = '2026-10-08'`,
      )
    ).rows[0]!;

    await openClassSession(db, {
      sessionId: csc401.id,
      actor: cscCoLecturer,
      ip: "10.20.2.20",
      now: institutionLocalToUtc("2026-10-08", "10:00"),
    });

    // 3. Run scheduled sweep job at Thu 2026-10-08 12:15 Lagos:
    //    - CSC401 (ended 12:00 + 10m grace = 12:10) MUST auto-close
    //    - Unopened earlier sessions (e.g. GST101 Mon, MCB101 Mon, ACC101 Wed) MUST be marked 'missed' & notify HODs
    const sweepResult = await runSessionSweep(db, {
      now: institutionLocalToUtc("2026-10-08", "12:15"),
      actorId: adminUser.id,
      ip: "127.0.0.1",
    });

    expect(sweepResult.autoClosedSessionIds).toContain(csc401.id);
    expect(sweepResult.markedMissedCount).toBeGreaterThanOrEqual(3);

    const csc401State = (
      await db.query<{ state: string }>("SELECT state FROM class_sessions WHERE id = $1", [
        csc401.id,
      ])
    ).rows[0]!.state;
    expect(csc401State).toBe("closed");

    // Verify missed session audit & HOD notification were written
    const missedAudits = await db.query<{ id: string }>(
      "SELECT id FROM audit_log WHERE action = 'session.missed'",
    );
    expect(missedAudits.rows.length).toBeGreaterThanOrEqual(3);
  });
});
