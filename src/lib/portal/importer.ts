import type { DatabaseClient } from "@/lib/db/client";
import type { PortalAdapter } from "@/lib/portal/types";
import { writeAuditLog } from "@/lib/audit/logger";

export interface PortalImportSummary {
  source: string;
  facultiesUpserted: number;
  departmentsUpserted: number;
  staffUpserted: number;
  studentsUpserted: number;
  coursesUpserted: number;
  offeringsUpserted: number;
  registrationsUpserted: number;
  venuesUpserted: number;
  slotsUpserted: number;
}

export async function importFromPortalAdapter(
  db: DatabaseClient,
  adapter: PortalAdapter,
  audit: { actorId?: string | null; ip?: string | null },
): Promise<PortalImportSummary> {
  const [students, staff, courses, offerings, registrations, venues, slots] = await Promise.all([
    adapter.getStudents(),
    adapter.getStaff ? adapter.getStaff() : Promise.resolve([]),
    adapter.getCourses(),
    adapter.getOfferings ? adapter.getOfferings() : Promise.resolve([]),
    adapter.getRegistrations(),
    adapter.getVenues ? adapter.getVenues() : Promise.resolve([]),
    adapter.getSlots ? adapter.getSlots() : Promise.resolve([]),
  ]);

  const summary: PortalImportSummary = {
    source: adapter.sourceName,
    facultiesUpserted: 0,
    departmentsUpserted: 0,
    staffUpserted: 0,
    studentsUpserted: 0,
    coursesUpserted: 0,
    offeringsUpserted: 0,
    registrationsUpserted: 0,
    venuesUpserted: 0,
    slotsUpserted: 0,
  };

  await db.transaction(async (tx) => {
    const facultyIds = new Map<string, string>();
    const departmentIds = new Map<string, string>();
    const userIdsByMatricOrStaff = new Map<string, string>();
    const courseIdsByCode = new Map<string, string>();
    const sessionIdsByName = new Map<string, string>();
    const semesterIdsByKey = new Map<string, string>();
    const offeringIdsByKey = new Map<string, string>();
    const venueIdsByName = new Map<string, string>();

    async function ensureFaculty(code: string, name: string): Promise<string> {
      const existing = facultyIds.get(code);
      if (existing) return existing;
      const res = await tx.query<{ id: string }>(
        `INSERT INTO faculties (code, name)
         VALUES ($1, $2)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()
         RETURNING id`,
        [code, name],
      );
      const id = res.rows[0]!.id;
      facultyIds.set(code, id);
      summary.facultiesUpserted++;
      return id;
    }

    async function ensureDepartment(
      deptCode: string,
      deptName: string,
      facultyCode: string,
      facultyName: string,
    ): Promise<string> {
      const existing = departmentIds.get(deptCode);
      if (existing) return existing;
      const facId = await ensureFaculty(facultyCode, facultyName);
      const res = await tx.query<{ id: string }>(
        `INSERT INTO departments (faculty_id, code, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE
           SET name = EXCLUDED.name, faculty_id = EXCLUDED.faculty_id, updated_at = NOW()
         RETURNING id`,
        [facId, deptCode, deptName],
      );
      const id = res.rows[0]!.id;
      departmentIds.set(deptCode, id);
      summary.departmentsUpserted++;
      return id;
    }

    async function ensureSessionAndSemester(
      sessionName: string,
      semesterName: string,
    ): Promise<{ sessionId: string; semesterId: string }> {
      let sessionId = sessionIdsByName.get(sessionName);
      if (!sessionId) {
        const res = await tx.query<{ id: string }>(
          `INSERT INTO academic_sessions (name, is_current)
           VALUES ($1, TRUE)
           ON CONFLICT (name) DO UPDATE SET updated_at = NOW()
           RETURNING id`,
          [sessionName],
        );
        sessionId = res.rows[0]!.id;
        sessionIdsByName.set(sessionName, sessionId);
      }

      const semKey = `${sessionName}::${semesterName}`;
      let semesterId = semesterIdsByKey.get(semKey);
      if (!semesterId) {
        const res = await tx.query<{ id: string }>(
          `INSERT INTO semesters (session_id, name, is_current)
           VALUES ($1, $2, TRUE)
           ON CONFLICT (session_id, name) DO UPDATE SET updated_at = NOW()
           RETURNING id`,
          [sessionId, semesterName],
        );
        semesterId = res.rows[0]!.id;
        semesterIdsByKey.set(semKey, semesterId);
      }

      return { sessionId, semesterId };
    }

    // 1. Staff (Lecturers, HODs, Admins, Auditors)
    for (const s of staff) {
      let deptId: string | null = null;
      if (s.departmentCode && s.departmentName && s.facultyCode && s.facultyName) {
        deptId = await ensureDepartment(
          s.departmentCode,
          s.departmentName,
          s.facultyCode,
          s.facultyName,
        );
      }

      const res = await tx.query<{ id: string }>(
        `INSERT INTO users (matric_or_staff_no, email, name, role, department_id, portal_ref)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (matric_or_staff_no) DO UPDATE
           SET email = EXCLUDED.email,
               name = EXCLUDED.name,
               role = EXCLUDED.role,
               department_id = COALESCE(EXCLUDED.department_id, users.department_id),
               portal_ref = EXCLUDED.portal_ref,
               updated_at = NOW()
         RETURNING id`,
        [s.staffNo, s.email, s.name, s.role, deptId, s.portalRef],
      );
      const userId = res.rows[0]!.id;
      userIdsByMatricOrStaff.set(s.staffNo, userId);
      summary.staffUpserted++;

      // Ensure HOD department role scope assignment
      if (s.role === "hod" && deptId) {
        await tx.query(
          `INSERT INTO roles_assignments (user_id, role, scope_type, scope_id)
           VALUES ($1, 'hod', 'department', $2)
           ON CONFLICT (user_id, role, scope_type, scope_id) DO NOTHING`,
          [userId, deptId],
        );
      }
    }

    // 2. Students
    for (const st of students) {
      const deptId = await ensureDepartment(
        st.departmentCode,
        st.departmentName,
        st.facultyCode,
        st.facultyName,
      );
      const res = await tx.query<{ id: string }>(
        `INSERT INTO users (matric_or_staff_no, email, name, role, department_id, level, portal_ref, portal_photo_url)
         VALUES ($1, $2, $3, 'student', $4, $5, $6, $7)
         ON CONFLICT (matric_or_staff_no) DO UPDATE
           SET email = EXCLUDED.email,
               name = EXCLUDED.name,
               department_id = EXCLUDED.department_id,
               level = EXCLUDED.level,
               portal_ref = EXCLUDED.portal_ref,
               portal_photo_url = COALESCE(EXCLUDED.portal_photo_url, users.portal_photo_url),
               updated_at = NOW()
         RETURNING id`,
        [
          st.matricNo,
          st.email,
          st.name,
          deptId,
          st.level,
          st.portalRef,
          st.photoUrl ?? null,
        ],
      );
      userIdsByMatricOrStaff.set(st.matricNo, res.rows[0]!.id);
      summary.studentsUpserted++;
    }

    // 3. Courses
    for (const c of courses) {
      const deptId = await ensureDepartment(
        c.departmentCode,
        c.departmentName,
        c.facultyCode,
        c.facultyName,
      );
      const res = await tx.query<{ id: string }>(
        `INSERT INTO courses (code, title, units, level, department_id, is_general)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (code) DO UPDATE
           SET title = EXCLUDED.title,
               units = EXCLUDED.units,
               level = EXCLUDED.level,
               department_id = EXCLUDED.department_id,
               is_general = EXCLUDED.is_general,
               updated_at = NOW()
         RETURNING id`,
        [c.code, c.title, c.units, c.level, deptId, c.isGeneral],
      );
      courseIdsByCode.set(c.code, res.rows[0]!.id);
      summary.coursesUpserted++;
    }

    async function resolveCourseId(code: string): Promise<string> {
      const cached = courseIdsByCode.get(code);
      if (cached) return cached;
      const res = await tx.query<{ id: string }>("SELECT id FROM courses WHERE code = $1", [code]);
      const id = res.rows[0]?.id;
      if (!id) throw new Error(`Unknown course code in import: ${code}`);
      courseIdsByCode.set(code, id);
      return id;
    }

    async function resolveUserId(matricOrStaffNo: string): Promise<string> {
      const cached = userIdsByMatricOrStaff.get(matricOrStaffNo);
      if (cached) return cached;
      const res = await tx.query<{ id: string }>(
        "SELECT id FROM users WHERE matric_or_staff_no = $1",
        [matricOrStaffNo],
      );
      const id = res.rows[0]?.id;
      if (!id) throw new Error(`Unknown user matric/staff number in import: ${matricOrStaffNo}`);
      userIdsByMatricOrStaff.set(matricOrStaffNo, id);
      return id;
    }

    // 4. Course Offerings & Offering Lecturers
    for (const off of offerings) {
      const courseId = await resolveCourseId(off.courseCode);
      const { sessionId, semesterId } = await ensureSessionAndSemester(
        off.sessionName,
        off.semesterName,
      );
      const res = await tx.query<{ id: string }>(
        `INSERT INTO course_offerings (course_id, session_id, semester_id, section, status)
         VALUES ($1, $2, $3, $4, 'active')
         ON CONFLICT (course_id, session_id, semester_id, section)
         DO UPDATE SET updated_at = NOW()
         RETURNING id`,
        [courseId, sessionId, semesterId, off.section],
      );
      const offeringId = res.rows[0]!.id;
      offeringIdsByKey.set(
        `${off.courseCode}::${off.sessionName}::${off.semesterName}::${off.section}`,
        offeringId,
      );
      summary.offeringsUpserted++;

      for (let i = 0; i < off.lecturerStaffNos.length; i++) {
        const staffNo = off.lecturerStaffNos[i]!;
        const lecturerId = await resolveUserId(staffNo);
        const role = i === 0 ? "lead" : "co_lecturer";
        await tx.query(
          `INSERT INTO offering_lecturers (offering_id, lecturer_id, role)
           VALUES ($1, $2, $3)
           ON CONFLICT (offering_id, lecturer_id)
           DO UPDATE SET role = EXCLUDED.role, updated_at = NOW()`,
          [offeringId, lecturerId, role],
        );
      }
    }

    async function resolveOfferingId(
      courseCode: string,
      sessionName: string,
      semesterName: string,
      section: string,
    ): Promise<string> {
      const key = `${courseCode}::${sessionName}::${semesterName}::${section}`;
      const cached = offeringIdsByKey.get(key);
      if (cached) return cached;

      const courseId = await resolveCourseId(courseCode);
      const { sessionId, semesterId } = await ensureSessionAndSemester(sessionName, semesterName);
      const res = await tx.query<{ id: string }>(
        `INSERT INTO course_offerings (course_id, session_id, semester_id, section, status)
         VALUES ($1, $2, $3, $4, 'active')
         ON CONFLICT (course_id, session_id, semester_id, section)
         DO UPDATE SET updated_at = NOW()
         RETURNING id`,
        [courseId, sessionId, semesterId, section],
      );
      const id = res.rows[0]!.id;
      offeringIdsByKey.set(key, id);
      return id;
    }

    // 5. Registrations
    for (const reg of registrations) {
      const offeringId = await resolveOfferingId(
        reg.courseCode,
        reg.sessionName,
        reg.semesterName,
        reg.section,
      );
      const studentId = await resolveUserId(reg.matricNo);
      await tx.query(
        `INSERT INTO registrations (offering_id, student_id, status, source, registration_type)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (offering_id, student_id)
         DO UPDATE SET status = EXCLUDED.status,
                       source = EXCLUDED.source,
                       registration_type = EXCLUDED.registration_type,
                       updated_at = NOW()`,
        [offeringId, studentId, reg.status, adapter.sourceName, reg.registrationType],
      );
      summary.registrationsUpserted++;
    }

    // 6. Venues (optional in portal bundle)
    for (const v of venues) {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO venues (name, building, capacity, lat, lng, tolerance_m, network_cidrs)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (name) DO UPDATE
           SET building = EXCLUDED.building,
               capacity = EXCLUDED.capacity,
               lat = EXCLUDED.lat,
               lng = EXCLUDED.lng,
               tolerance_m = EXCLUDED.tolerance_m,
               network_cidrs = EXCLUDED.network_cidrs,
               updated_at = NOW()
         RETURNING id`,
        [v.name, v.building, v.capacity, v.lat ?? null, v.lng ?? null, v.toleranceM, v.networkCidrs],
      );
      venueIdsByName.set(v.name, res.rows[0]!.id);
      summary.venuesUpserted++;
    }

    // 7. Timetable Slots (optional in portal bundle)
    for (const slot of slots) {
      const offeringId = await resolveOfferingId(
        slot.courseCode,
        slot.sessionName,
        slot.semesterName,
        slot.section,
      );
      const lecturerId = await resolveUserId(slot.lecturerStaffNo);
      let venueId = venueIdsByName.get(slot.venueName);
      if (!venueId) {
        const vRes = await tx.query<{ id: string }>("SELECT id FROM venues WHERE name = $1", [
          slot.venueName,
        ]);
        venueId = vRes.rows[0]?.id;
        if (!venueId) throw new Error(`Unknown venue name in slot import: ${slot.venueName}`);
        venueIdsByName.set(slot.venueName, venueId);
      }

      // Avoid duplicating identical slots on re-import
      const existingSlot = await tx.query<{ id: string }>(
        `SELECT id FROM timetable_slots
          WHERE offering_id = $1 AND venue_id = $2 AND lecturer_id = $3
            AND weekday = $4 AND start_time = $5::time AND end_time = $6::time`,
        [offeringId, venueId, lecturerId, slot.weekday, slot.startTime, slot.endTime],
      );
      if (existingSlot.rows.length === 0) {
        await tx.query(
          `INSERT INTO timetable_slots (offering_id, venue_id, lecturer_id, weekday, start_time, end_time, valid_from, valid_to)
           VALUES ($1, $2, $3, $4, $5::time, $6::time, $7::date, $8::date)`,
          [
            offeringId,
            venueId,
            lecturerId,
            slot.weekday,
            slot.startTime,
            slot.endTime,
            slot.validFrom,
            slot.validTo,
          ],
        );
        summary.slotsUpserted++;
      }
    }

    await writeAuditLog(tx, {
      actorId: audit.actorId ?? null,
      action: "portal.import",
      entityType: "portal_sync",
      entityId: adapter.sourceName,
      after: { ...summary },
      ip: audit.ip ?? null,
    });
  });

  return summary;
}
