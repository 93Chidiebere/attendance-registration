import type { DatabaseClient } from "@/lib/db/client";

export interface OfferingRosterStudent {
  registrationId: string;
  studentId: string;
  matricNo: string;
  name: string;
  email: string;
  studentLevel: number | null;
  studentDepartmentCode: string | null;
  studentDepartmentName: string | null;
  status: string;
  registrationType: string;
  isCarryover: boolean;
}

export interface OfferingRosterView {
  offering: {
    id: string;
    courseCode: string;
    courseTitle: string;
    courseLevel: number;
    units: number;
    isGeneral: boolean;
    departmentId: string;
    departmentCode: string;
    departmentName: string;
    sessionName: string;
    semesterName: string;
    section: string;
    status: string;
  };
  lecturers: Array<{ id: string; staffNo: string; name: string; role: string }>;
  counts: {
    totalRegistered: number;
    normalCount: number;
    carryoverCount: number;
    generalCount: number;
    crossDepartmentCount: number;
  };
  students: OfferingRosterStudent[];
}

/**
 * Course-offering view (Section 5):
 * The primary unit of attendance, naturally surfacing carryover and GST cross-department students.
 */
export async function getOfferingRosterView(
  db: DatabaseClient,
  offeringId: string,
): Promise<OfferingRosterView | null> {
  const offRes = await db.query<{
    id: string;
    course_code: string;
    course_title: string;
    course_level: number;
    units: number;
    is_general: boolean;
    department_id: string;
    department_code: string;
    department_name: string;
    session_name: string;
    semester_name: string;
    section: string;
    status: string;
  }>(
    `SELECT co.id,
            c.code AS course_code,
            c.title AS course_title,
            c.level AS course_level,
            c.units,
            c.is_general,
            d.id AS department_id,
            d.code AS department_code,
            d.name AS department_name,
            s.name AS session_name,
            sem.name AS semester_name,
            co.section,
            co.status
       FROM course_offerings co
       JOIN courses c ON c.id = co.course_id
       JOIN departments d ON d.id = c.department_id
       JOIN academic_sessions s ON s.id = co.session_id
       JOIN semesters sem ON sem.id = co.semester_id
      WHERE co.id = $1`,
    [offeringId],
  );

  const off = offRes.rows[0];
  if (!off) return null;

  const [lecturersRes, studentsRes] = await Promise.all([
    db.query<{ id: string; staff_no: string; name: string; role: string }>(
      `SELECT u.id, u.matric_or_staff_no AS staff_no, u.name, ol.role
         FROM offering_lecturers ol
         JOIN users u ON u.id = ol.lecturer_id
        WHERE ol.offering_id = $1
        ORDER BY CASE ol.role WHEN 'lead' THEN 0 ELSE 1 END, u.name ASC`,
      [offeringId],
    ),
    db.query<{
      registration_id: string;
      student_id: string;
      matric_no: string;
      name: string;
      email: string;
      student_level: number | null;
      student_department_code: string | null;
      student_department_name: string | null;
      status: string;
      registration_type: string;
    }>(
      `SELECT r.id AS registration_id,
              u.id AS student_id,
              u.matric_or_staff_no AS matric_no,
              u.name,
              u.email,
              u.level AS student_level,
              sd.code AS student_department_code,
              sd.name AS student_department_name,
              r.status,
              r.registration_type
         FROM registrations r
         JOIN users u ON u.id = r.student_id
         LEFT JOIN departments sd ON sd.id = u.department_id
        WHERE r.offering_id = $1 AND r.status = 'registered'
        ORDER BY u.matric_or_staff_no ASC`,
      [offeringId],
    ),
  ]);

  const students: OfferingRosterStudent[] = studentsRes.rows.map((r) => {
    const isCarryover =
      r.registration_type === "carryover" ||
      (r.student_level !== null && r.student_level > off.course_level && !off.is_general);
    return {
      registrationId: r.registration_id,
      studentId: r.student_id,
      matricNo: r.matric_no,
      name: r.name,
      email: r.email,
      studentLevel: r.student_level,
      studentDepartmentCode: r.student_department_code,
      studentDepartmentName: r.student_department_name,
      status: r.status,
      registrationType: r.registration_type,
      isCarryover,
    };
  });

  const carryoverCount = students.filter((s) => s.isCarryover).length;
  const generalCount = students.filter((s) => s.registrationType === "general").length;
  const normalCount = students.filter((s) => !s.isCarryover && s.registrationType === "normal").length;
  const crossDepartmentCount = students.filter(
    (s) => s.studentDepartmentCode !== null && s.studentDepartmentCode !== off.department_code,
  ).length;

  return {
    offering: {
      id: off.id,
      courseCode: off.course_code,
      courseTitle: off.course_title,
      courseLevel: off.course_level,
      units: off.units,
      isGeneral: off.is_general,
      departmentId: off.department_id,
      departmentCode: off.department_code,
      departmentName: off.department_name,
      sessionName: off.session_name,
      semesterName: off.semester_name,
      section: off.section,
      status: off.status,
    },
    lecturers: lecturersRes.rows.map((l) => ({
      id: l.id,
      staffNo: l.staff_no,
      name: l.name,
      role: l.role,
    })),
    counts: {
      totalRegistered: students.length,
      normalCount,
      carryoverCount,
      generalCount,
      crossDepartmentCount,
    },
    students,
  };
}

/**
 * Derived Department View (Section 5 & 10):
 * Aggregates departmental students by level AND offerings hosted by the department.
 */
export async function getDepartmentView(db: DatabaseClient, departmentId: string) {
  const deptRes = await db.query<{
    id: string;
    code: string;
    name: string;
    faculty_id: string;
    faculty_code: string;
    faculty_name: string;
  }>(
    `SELECT d.id, d.code, d.name, f.id AS faculty_id, f.code AS faculty_code, f.name AS faculty_name
       FROM departments d
       JOIN faculties f ON f.id = d.faculty_id
      WHERE d.id = $1`,
    [departmentId],
  );
  const department = deptRes.rows[0];
  if (!department) return null;

  const [studentsByLevel, offerings] = await Promise.all([
    db.query<{ level: number; student_count: number }>(
      `SELECT level, COUNT(*)::int AS student_count
         FROM users
        WHERE role = 'student' AND department_id = $1 AND status = 'active'
        GROUP BY level
        ORDER BY level ASC`,
      [departmentId],
    ),
    db.query<{
      offering_id: string;
      course_code: string;
      course_title: string;
      course_level: number;
      is_general: boolean;
      section: string;
      registered_count: number;
      carryover_count: number;
    }>(
      `SELECT co.id AS offering_id,
              c.code AS course_code,
              c.title AS course_title,
              c.level AS course_level,
              c.is_general,
              co.section,
              COUNT(r.id) FILTER (WHERE r.status = 'registered')::int AS registered_count,
              COUNT(r.id) FILTER (WHERE r.status = 'registered' AND r.registration_type = 'carryover')::int AS carryover_count
         FROM course_offerings co
         JOIN courses c ON c.id = co.course_id
         LEFT JOIN registrations r ON r.offering_id = co.id
        WHERE c.department_id = $1
        GROUP BY co.id, c.code, c.title, c.level, c.is_general, co.section
        ORDER BY c.level ASC, c.code ASC`,
      [departmentId],
    ),
  ]);

  const totalStudents = studentsByLevel.rows.reduce((sum, r) => sum + Number(r.student_count), 0);

  return {
    department: {
      id: department.id,
      code: department.code,
      name: department.name,
      facultyId: department.faculty_id,
      facultyCode: department.faculty_code,
      facultyName: department.faculty_name,
    },
    totalStudents,
    studentsByLevel: studentsByLevel.rows.map((r) => ({
      level: r.level,
      studentCount: Number(r.student_count),
    })),
    offerings: offerings.rows.map((o) => ({
      offeringId: o.offering_id,
      courseCode: o.course_code,
      courseTitle: o.course_title,
      courseLevel: o.course_level,
      isGeneral: o.is_general,
      section: o.section,
      registeredCount: Number(o.registered_count),
      carryoverCount: Number(o.carryover_count),
    })),
  };
}

/**
 * Derived Year / Level View (Section 5 & 10):
 * Shows all students in a given academic level (optionally filtered to a department)
 * and the exact offerings they are registered for (including carryovers and GST courses).
 */
export async function getLevelView(
  db: DatabaseClient,
  params: { level: number; departmentId?: string },
) {
  const values: unknown[] = [params.level];
  let deptClause = "";
  if (params.departmentId) {
    values.push(params.departmentId);
    deptClause = "AND u.department_id = $2";
  }

  const [studentsRes, offeringsRes] = await Promise.all([
    db.query<{
      id: string;
      matric_no: string;
      name: string;
      department_code: string | null;
      registered_courses: number;
      carryover_courses: number;
    }>(
      `SELECT u.id,
              u.matric_or_staff_no AS matric_no,
              u.name,
              d.code AS department_code,
              COUNT(r.id) FILTER (WHERE r.status = 'registered')::int AS registered_courses,
              COUNT(r.id) FILTER (WHERE r.status = 'registered' AND r.registration_type = 'carryover')::int AS carryover_courses
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN registrations r ON r.student_id = u.id
        WHERE u.role = 'student' AND u.level = $1 ${deptClause}
        GROUP BY u.id, u.matric_or_staff_no, u.name, d.code
        ORDER BY u.matric_or_staff_no ASC`,
      values,
    ),
    db.query<{
      offering_id: string;
      course_code: string;
      course_title: string;
      course_level: number;
      is_general: boolean;
      level_student_count: number;
      carryover_student_count: number;
    }>(
      `SELECT co.id AS offering_id,
              c.code AS course_code,
              c.title AS course_title,
              c.level AS course_level,
              c.is_general,
              COUNT(r.id)::int AS level_student_count,
              COUNT(r.id) FILTER (WHERE r.registration_type = 'carryover')::int AS carryover_student_count
         FROM registrations r
         JOIN users u ON u.id = r.student_id
         JOIN course_offerings co ON co.id = r.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE r.status = 'registered' AND u.role = 'student' AND u.level = $1 ${deptClause}
        GROUP BY co.id, c.code, c.title, c.level, c.is_general
        ORDER BY c.is_general DESC, c.level ASC, c.code ASC`,
      values,
    ),
  ]);

  return {
    level: params.level,
    departmentId: params.departmentId ?? null,
    totalStudents: studentsRes.rows.length,
    students: studentsRes.rows.map((s) => ({
      id: s.id,
      matricNo: s.matric_no,
      name: s.name,
      departmentCode: s.department_code,
      registeredCourses: Number(s.registered_courses),
      carryoverCourses: Number(s.carryover_courses),
    })),
    offeringsTakenByLevel: offeringsRes.rows.map((o) => ({
      offeringId: o.offering_id,
      courseCode: o.course_code,
      courseTitle: o.course_title,
      courseLevel: o.course_level,
      isGeneral: o.is_general,
      levelStudentCount: Number(o.level_student_count),
      carryoverStudentCount: Number(o.carryover_student_count),
    })),
  };
}

/**
 * Derived Faculty Rollup (Section 10):
 * Rollups come strictly from SQL queries, never separate databases.
 */
export async function getFacultyRollup(db: DatabaseClient, facultyId?: string) {
  const params: unknown[] = [];
  const whereClause = facultyId ? ((params.push(facultyId), "WHERE f.id = $1")) : "";

  const res = await db.query<{
    faculty_id: string;
    faculty_code: string;
    faculty_name: string;
    department_count: number;
    student_count: number;
    course_count: number;
    offering_count: number;
  }>(
    `SELECT f.id AS faculty_id,
            f.code AS faculty_code,
            f.name AS faculty_name,
            COUNT(DISTINCT d.id)::int AS department_count,
            COUNT(DISTINCT u.id) FILTER (WHERE u.role = 'student' AND u.status = 'active')::int AS student_count,
            COUNT(DISTINCT c.id)::int AS course_count,
            COUNT(DISTINCT co.id)::int AS offering_count
       FROM faculties f
       LEFT JOIN departments d ON d.faculty_id = f.id
       LEFT JOIN users u ON u.department_id = d.id
       LEFT JOIN courses c ON c.department_id = d.id
       LEFT JOIN course_offerings co ON co.course_id = c.id
      ${whereClause}
      GROUP BY f.id, f.code, f.name
      ORDER BY f.name ASC`,
    params,
  );

  return res.rows.map((r) => ({
    facultyId: r.faculty_id,
    facultyCode: r.faculty_code,
    facultyName: r.faculty_name,
    departmentCount: Number(r.department_count),
    studentCount: Number(r.student_count),
    courseCount: Number(r.course_count),
    offeringCount: Number(r.offering_count),
  }));
}
