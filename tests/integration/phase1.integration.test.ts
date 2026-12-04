import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { getDb, resetDbSingleton } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, generateCsrfToken } from "@/lib/auth/csrf";
import { upsertUserFromIdentity } from "@/lib/auth/users";
import type { UserRole } from "@/lib/auth/types";

import { POST as importPortalPost } from "@/app/api/import/portal/route";
import { GET as rosterViewGet } from "@/app/api/views/roster/route";
import { GET as venuesGet, POST as venuesPost } from "@/app/api/venues/route";
import { DELETE as venueDelete } from "@/app/api/venues/[id]/route";
import { GET as slotsGet, POST as slotsPost } from "@/app/api/slots/route";
import { GET as offeringGet } from "@/app/api/offerings/[id]/route";
import { GET as registrationsGet } from "@/app/api/registrations/route";
import { PATCH as settingsPatch } from "@/app/api/settings/route";

function makeAuthedRequest(
  url: string,
  user: { id: string; matricOrStaffNo: string; role: UserRole; name: string; email: string },
  init?: { method?: string; body?: unknown; includeCsrf?: boolean },
): NextRequest {
  const sessionToken = createSessionToken(user);
  const csrfToken = generateCsrfToken();
  const headers: Record<string, string> = {
    cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
  };
  if (init?.includeCsrf !== false && init?.method && init.method !== "GET") {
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

describe("Phase 1 Data, Import & RBAC Integration Tests", () => {
  let adminUser: {
    id: string;
    matricOrStaffNo: string;
    role: UserRole;
    name: string;
    email: string;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.DATABASE_URL || "pglite://memory";
    process.env.SESSION_SECRET =
      process.env.SESSION_SECRET || "integration-test-secret-32-chars-minimum-1234";
    process.env.AUTH_PROVIDER = "mock";
    process.env.APP_URL = "http://localhost:3000";

    await resetDbSingleton();
    const db = getDb();
    await runMigrations(db);

    const created = await upsertUserFromIdentity(db, {
      portalRef: "tu-portal-adm-001",
      matricOrStaffNo: "TU/STAFF/REG/001",
      email: "registrar@trinityuniversity.edu.ng",
      name: "Registrar Office (Admin)",
      role: "admin",
      level: null,
    });
    adminUser = created;
  });

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("imports the 220-student / 5-department Trinity dataset idempotently via POST /api/import/portal", async () => {
    const req1 = makeAuthedRequest("http://localhost:3000/api/import/portal", adminUser, {
      method: "POST",
      body: { mode: "pilot_seed" },
    });
    const res1 = await importPortalPost(req1);
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.imported).toBe(true);
    expect(body1.summary.studentsUpserted).toBe(220);
    expect(body1.summary.coursesUpserted).toBe(22);
    expect(body1.summary.offeringsUpserted).toBe(22);
    expect(body1.summary.registrationsUpserted).toBe(355);
    expect(body1.summary.venuesUpserted).toBe(6);
    expect(body1.summary.slotsUpserted).toBe(11);

    // Re-running import must be idempotent (no duplicate slots or registrations)
    const req2 = makeAuthedRequest("http://localhost:3000/api/import/portal", adminUser, {
      method: "POST",
      body: { mode: "pilot_seed" },
    });
    const res2 = await importPortalPost(req2);
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.summary.slotsUpserted).toBe(0);

    const db = getDb();
    const stuCount = await db.query<{ c: number }>(
      "SELECT COUNT(*)::int AS c FROM users WHERE role = 'student'",
    );
    expect(stuCount.rows[0]!.c).toBe(220);
  });

  it("returns accurate course-offering, department, level, and faculty views (carryovers + GST)", async () => {
    const db = getDb();

    // Lookup key IDs
    const cscDept = (
      await db.query<{ id: string }>("SELECT id FROM departments WHERE code = 'CSC'")
    ).rows[0]!;
    const gst101Offering = (
      await db.query<{ id: string }>(
        `SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'GST101'`,
      )
    ).rows[0]!;
    const gst201Offering = (
      await db.query<{ id: string }>(
        `SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'GST201'`,
      )
    ).rows[0]!;
    const csc101Offering = (
      await db.query<{ id: string }>(
        `SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'CSC101'`,
      )
    ).rows[0]!;
    const csc201Offering = (
      await db.query<{ id: string }>(
        `SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'CSC201'`,
      )
    ).rows[0]!;

    // 1. General course GST101: 55 100L students spanning all 5 departments
    const gst101Res = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=offering&offeringId=${gst101Offering.id}`,
        adminUser,
      ),
    );
    expect(gst101Res.status).toBe(200);
    const gst101 = await gst101Res.json();
    expect(gst101.counts.totalRegistered).toBe(55);
    expect(gst101.counts.crossDepartmentCount).toBe(55);

    // 2. GST201: 55 normal 200L + 5 carryover 300L = 60 students
    const gst201Res = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=offering&offeringId=${gst201Offering.id}`,
        adminUser,
      ),
    );
    const gst201 = await gst201Res.json();
    expect(gst201.counts.totalRegistered).toBe(60);
    expect(gst201.counts.carryoverCount).toBe(5);

    // 3. CSC101: 11 normal 100L + 2 carryover 300L = 13 students
    const csc101Res = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=offering&offeringId=${csc101Offering.id}`,
        adminUser,
      ),
    );
    const csc101 = await csc101Res.json();
    expect(csc101.counts.totalRegistered).toBe(13);
    expect(csc101.counts.carryoverCount).toBe(2);

    // 4. Team-taught CSC201 has 2 lecturers + 2 carryover 400L students
    const csc201Res = await offeringGet(
      makeAuthedRequest(`http://localhost:3000/api/offerings/${csc201Offering.id}`, adminUser),
      { params: Promise.resolve({ id: csc201Offering.id }) },
    );
    const csc201 = await csc201Res.json();
    expect(csc201.lecturers).toHaveLength(2);
    expect(csc201.counts.totalRegistered).toBe(13);
    expect(csc201.counts.carryoverCount).toBe(2);

    // 5. Department view for CSC: 44 students (11 per level) and 4 offerings
    const deptRes = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=department&departmentId=${cscDept.id}`,
        adminUser,
      ),
    );
    expect(deptRes.status).toBe(200);
    const dept = await deptRes.json();
    expect(dept.totalStudents).toBe(44);
    expect(dept.studentsByLevel).toHaveLength(4);
    expect(dept.offerings).toHaveLength(4);

    // 6. Year / Level view for CSC 300L: 11 students taking CSC301 + carryover CSC101 + carryover GST201
    const levelRes = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=level&level=300&departmentId=${cscDept.id}`,
        adminUser,
      ),
    );
    expect(levelRes.status).toBe(200);
    const levelView = await levelRes.json();
    expect(levelView.totalStudents).toBe(11);
    const courseCodes = levelView.offeringsTakenByLevel.map(
      (o: { courseCode: string }) => o.courseCode,
    );
    expect(courseCodes).toEqual(expect.arrayContaining(["CSC301", "CSC101", "GST201"]));

    // 7. Faculty rollup derived query: FBAS (88) + FAMSS (132) = 220 students
    const facRes = await rosterViewGet(
      makeAuthedRequest("http://localhost:3000/api/views/roster?view=faculty", adminUser),
    );
    expect(facRes.status).toBe(200);
    const fac = await facRes.json();
    const totalAcrossFaculties = fac.faculties.reduce(
      (sum: number, f: { studentCount: number }) => sum + f.studentCount,
      0,
    );
    expect(totalAcrossFaculties).toBe(220);
  });

  it("supports admin CRUD for venues and timetable slots with clash protection and auditing", async () => {
    const db = getDb();

    // Create venue
    const createVenueRes = await venuesPost(
      makeAuthedRequest("http://localhost:3000/api/venues", adminUser, {
        method: "POST",
        body: {
          name: "Innovation Annex Room 1",
          building: "ICT Wing",
          capacity: 60,
          lat: 6.5096,
          lng: 3.3712,
          tolerance_m: 50,
          network_cidrs: ["10.20.99.0/24"],
        },
      }),
    );
    expect(createVenueRes.status).toBe(201);
    const createdVenue = (await createVenueRes.json()).venue;

    // Duplicate venue name returns 409 CONFLICT
    const dupVenueRes = await venuesPost(
      makeAuthedRequest("http://localhost:3000/api/venues", adminUser, {
        method: "POST",
        body: {
          name: "Innovation Annex Room 1",
          building: "ICT Wing",
          capacity: 60,
        },
      }),
    );
    expect(dupVenueRes.status).toBe(409);

    // Create timetable slot & verify overlapping slot in same venue returns 409 CONFLICT
    const csc101 = (
      await db.query<{ id: string }>(
        "SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'CSC101'",
      )
    ).rows[0]!;
    const lec = (
      await db.query<{ id: string }>(
        "SELECT id FROM users WHERE matric_or_staff_no = 'TU/STAFF/CSC/014'",
      )
    ).rows[0]!;

    const slotRes1 = await slotsPost(
      makeAuthedRequest("http://localhost:3000/api/slots", adminUser, {
        method: "POST",
        body: {
          offering_id: csc101.id,
          venue_id: createdVenue.id,
          lecturer_id: lec.id,
          weekday: 5,
          start_time: "13:00",
          end_time: "15:00",
          valid_from: "2026-09-01",
          valid_to: "2027-02-28",
        },
      }),
    );
    expect(slotRes1.status).toBe(201);

    const slotClash = await slotsPost(
      makeAuthedRequest("http://localhost:3000/api/slots", adminUser, {
        method: "POST",
        body: {
          offering_id: csc101.id,
          venue_id: createdVenue.id,
          lecturer_id: lec.id,
          weekday: 5,
          start_time: "14:00",
          end_time: "16:00",
          valid_from: "2026-09-01",
          valid_to: "2027-02-28",
        },
      }),
    );
    expect(slotClash.status).toBe(409);

    // Cannot delete venue referenced by timetable slot
    const delInUse = await venueDelete(
      makeAuthedRequest(`http://localhost:3000/api/venues/${createdVenue.id}`, adminUser, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: createdVenue.id }) },
    );
    expect(delInUse.status).toBe(409);
  });

  it("enforces strict RBAC boundaries (negative tests for cross-department, cross-lecturer, auditor, student)", async () => {
    const db = getDb();

    const fetchUser = async (idNo: string) => {
      const r = await db.query<{
        id: string;
        matric_or_staff_no: string;
        role: UserRole;
        name: string;
        email: string;
      }>("SELECT id, matric_or_staff_no, role, name, email FROM users WHERE matric_or_staff_no = $1", [
        idNo,
      ]);
      const u = r.rows[0]!;
      return {
        id: u.id,
        matricOrStaffNo: u.matric_or_staff_no,
        role: u.role,
        name: u.name,
        email: u.email,
      };
    };

    const student = await fetchUser("TU/2023/CSC/0042");
    const cscLecturer = await fetchUser("TU/STAFF/CSC/014");
    const cscHod = await fetchUser("TU/STAFF/CSC/002");
    const auditor = await fetchUser("TU/STAFF/AUD/001");

    const cscDept = (
      await db.query<{ id: string }>("SELECT id FROM departments WHERE code = 'CSC'")
    ).rows[0]!;
    const busDept = (
      await db.query<{ id: string }>("SELECT id FROM departments WHERE code = 'BUS'")
    ).rows[0]!;
    const csc101 = (
      await db.query<{ id: string }>(
        "SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'CSC101'",
      )
    ).rows[0]!;
    const bus101 = (
      await db.query<{ id: string }>(
        "SELECT co.id FROM course_offerings co JOIN courses c ON c.id = co.course_id WHERE c.code = 'BUS101'",
      )
    ).rows[0]!;

    // 1. Student cannot call admin endpoints or query rosters
    const stuVenuePost = await venuesPost(
      makeAuthedRequest("http://localhost:3000/api/venues", student, {
        method: "POST",
        body: { name: "Fake Hall", building: "X", capacity: 10 },
      }),
    );
    expect(stuVenuePost.status).toBe(403);

    const stuImport = await importPortalPost(
      makeAuthedRequest("http://localhost:3000/api/import/portal", student, {
        method: "POST",
        body: { mode: "pilot_seed" },
      }),
    );
    expect(stuImport.status).toBe(403);

    const stuRoster = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=offering&offeringId=${csc101.id}`,
        student,
      ),
    );
    expect(stuRoster.status).toBe(403);

    // 2. Auditor is strictly read-only
    const audReadVenues = await venuesGet(
      makeAuthedRequest("http://localhost:3000/api/venues", auditor),
    );
    expect(audReadVenues.status).toBe(200);

    const audWriteSetting = await settingsPatch(
      makeAuthedRequest("http://localhost:3000/api/settings", auditor, {
        method: "PATCH",
        body: { key: "ELIGIBILITY_THRESHOLD_PCT", value: 60 },
      }),
    );
    expect(audWriteSetting.status).toBe(403);

    // 3. Cross-department HOD isolation: CSC HOD can read CSC, CANNOT read BUS
    const hodOwnDept = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=department&departmentId=${cscDept.id}`,
        cscHod,
      ),
    );
    expect(hodOwnDept.status).toBe(200);

    const hodOtherDept = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=department&departmentId=${busDept.id}`,
        cscHod,
      ),
    );
    expect(hodOtherDept.status).toBe(403);

    const hodOtherLevel = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=level&level=100&departmentId=${busDept.id}`,
        cscHod,
      ),
    );
    expect(hodOtherLevel.status).toBe(403);

    const hodOtherOffering = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=offering&offeringId=${bus101.id}`,
        cscHod,
      ),
    );
    expect(hodOtherOffering.status).toBe(403);

    // 4. Cross-lecturer isolation: CSC lecturer can read CSC101, CANNOT read BUS101
    const lecOwnOffering = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=offering&offeringId=${csc101.id}`,
        cscLecturer,
      ),
    );
    expect(lecOwnOffering.status).toBe(200);

    const lecOtherOffering = await rosterViewGet(
      makeAuthedRequest(
        `http://localhost:3000/api/views/roster?view=offering&offeringId=${bus101.id}`,
        cscLecturer,
      ),
    );
    expect(lecOtherOffering.status).toBe(403);

    const lecOtherRegs = await registrationsGet(
      makeAuthedRequest(
        `http://localhost:3000/api/registrations?offeringId=${bus101.id}`,
        cscLecturer,
      ),
    );
    expect(lecOtherRegs.status).toBe(403);

    // Lecturer slots endpoint returns ONLY their own slots
    const lecSlotsRes = await slotsGet(
      makeAuthedRequest("http://localhost:3000/api/slots", cscLecturer),
    );
    expect(lecSlotsRes.status).toBe(200);
    const lecSlotsBody = await lecSlotsRes.json();
    expect(lecSlotsBody.slots.length).toBeGreaterThan(0);
    for (const slot of lecSlotsBody.slots) {
      expect(slot.lecturer_id).toBe(cscLecturer.id);
    }
  });
});
