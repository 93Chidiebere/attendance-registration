import { NextRequest } from "next/server";
import { getUserDepartmentScopes, requireAuth } from "@/lib/auth/rbac";
import { courseCreateSchema } from "@/lib/academics/validators";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["admin", "hod", "lecturer", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const { user, db } = auth.ctx;

  if (user.role === "admin" || user.role === "auditor") {
    const res = await db.query(
      `SELECT c.id, c.code, c.title, c.units, c.level, c.is_general, c.department_id,
              d.code AS department_code, d.name AS department_name
         FROM courses c
         JOIN departments d ON d.id = c.department_id
        ORDER BY c.code ASC`,
    );
    return jsonOk({ courses: res.rows });
  }

  if (user.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, user.id);
    if (deptIds.length === 0) return jsonOk({ courses: [] });
    const res = await db.query(
      `SELECT c.id, c.code, c.title, c.units, c.level, c.is_general, c.department_id,
              d.code AS department_code, d.name AS department_name
         FROM courses c
         JOIN departments d ON d.id = c.department_id
        WHERE c.department_id = ANY($1::uuid[])
        ORDER BY c.code ASC`,
      [deptIds],
    );
    return jsonOk({ courses: res.rows });
  }

  // Lecturer: only courses they are assigned to teach
  const res = await db.query(
    `SELECT DISTINCT c.id, c.code, c.title, c.units, c.level, c.is_general, c.department_id,
            d.code AS department_code, d.name AS department_name
       FROM courses c
       JOIN departments d ON d.id = c.department_id
       JOIN course_offerings co ON co.course_id = c.id
       LEFT JOIN offering_lecturers ol ON ol.offering_id = co.id
       LEFT JOIN timetable_slots ts ON ts.offering_id = co.id
      WHERE ol.lecturer_id = $1 OR ts.lecturer_id = $1
      ORDER BY c.code ASC`,
    [user.id],
  );
  return jsonOk({ courses: res.rows });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = courseCreateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid course details.", 400, {
      issues: parsed.error.issues,
    });
  }

  const c = parsed.data;
  try {
    const res = await auth.ctx.db.query<{ id: string }>(
      `INSERT INTO courses (code, title, units, level, department_id, is_general)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, code, title, units, level, department_id, is_general, created_at, updated_at`,
      [c.code, c.title, c.units, c.level, c.department_id, c.is_general],
    );
    const created = res.rows[0]!;
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "course.create",
      entityType: "course",
      entityId: created.id,
      after: created as unknown as Record<string, unknown>,
      ip: getClientIp(req),
    });
    return jsonOk({ course: created }, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("unique") || msg.includes("duplicate")) {
      return jsonError("CONFLICT", "A course with that code already exists.", 409);
    }
    return jsonError("VALIDATION_ERROR", "Could not create course (check department_id).", 400);
  }
}
