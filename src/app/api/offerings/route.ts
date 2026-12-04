import { NextRequest } from "next/server";
import {
  getLecturerOfferingIds,
  getUserDepartmentScopes,
  requireAuth,
} from "@/lib/auth/rbac";
import { offeringCreateSchema } from "@/lib/academics/validators";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;

  const { user, db } = auth.ctx;

  const baseSelect = `
    SELECT co.id, co.section, co.status,
           c.id AS course_id, c.code AS course_code, c.title AS course_title,
           c.units, c.level AS course_level, c.is_general,
           d.id AS department_id, d.code AS department_code, d.name AS department_name,
           s.id AS session_id, s.name AS session_name,
           sem.id AS semester_id, sem.name AS semester_name,
           COUNT(DISTINCT r.id) FILTER (WHERE r.status = 'registered')::int AS registered_count
      FROM course_offerings co
      JOIN courses c ON c.id = co.course_id
      JOIN departments d ON d.id = c.department_id
      JOIN academic_sessions s ON s.id = co.session_id
      JOIN semesters sem ON sem.id = co.semester_id
      LEFT JOIN registrations r ON r.offering_id = co.id`;

  if (user.role === "admin" || user.role === "auditor") {
    const res = await db.query(
      `${baseSelect}
       GROUP BY co.id, c.id, d.id, s.id, sem.id
       ORDER BY c.code ASC, co.section ASC`,
    );
    return jsonOk({ offerings: res.rows });
  }

  if (user.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, user.id);
    if (deptIds.length === 0) return jsonOk({ offerings: [] });
    const res = await db.query(
      `${baseSelect}
       WHERE c.department_id = ANY($1::uuid[])
       GROUP BY co.id, c.id, d.id, s.id, sem.id
       ORDER BY c.code ASC, co.section ASC`,
      [deptIds],
    );
    return jsonOk({ offerings: res.rows });
  }

  if (user.role === "lecturer") {
    const offeringIds = await getLecturerOfferingIds(db, user.id);
    if (offeringIds.length === 0) return jsonOk({ offerings: [] });
    const res = await db.query(
      `${baseSelect}
       WHERE co.id = ANY($1::uuid[])
       GROUP BY co.id, c.id, d.id, s.id, sem.id
       ORDER BY c.code ASC, co.section ASC`,
      [offeringIds],
    );
    return jsonOk({ offerings: res.rows });
  }

  // Student or course_rep: only offerings they are registered in
  const res = await db.query(
    `${baseSelect}
     WHERE EXISTS (
       SELECT 1 FROM registrations myr
        WHERE myr.offering_id = co.id AND myr.student_id = $1 AND myr.status = 'registered'
     )
     GROUP BY co.id, c.id, d.id, s.id, sem.id
     ORDER BY c.code ASC, co.section ASC`,
    [user.id],
  );
  return jsonOk({ offerings: res.rows });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = offeringCreateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid course offering details.", 400, {
      issues: parsed.error.issues,
    });
  }

  const o = parsed.data;
  try {
    const created = await auth.ctx.db.transaction(async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO course_offerings (course_id, session_id, semester_id, section, status)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, course_id, session_id, semester_id, section, status, created_at, updated_at`,
        [o.course_id, o.session_id, o.semester_id, o.section, o.status],
      );
      const row = res.rows[0]!;
      if (o.lecturer_ids && o.lecturer_ids.length > 0) {
        for (let i = 0; i < o.lecturer_ids.length; i++) {
          await tx.query(
            `INSERT INTO offering_lecturers (offering_id, lecturer_id, role)
             VALUES ($1, $2, $3)
             ON CONFLICT (offering_id, lecturer_id) DO NOTHING`,
            [row.id, o.lecturer_ids[i], i === 0 ? "lead" : "co_lecturer"],
          );
        }
      }
      await writeAuditLog(tx, {
        actorId: auth.ctx.user.id,
        action: "offering.create",
        entityType: "course_offering",
        entityId: row.id,
        after: { ...row, lecturer_ids: o.lecturer_ids ?? [] },
        ip: getClientIp(req),
      });
      return row;
    });

    return jsonOk({ offering: created }, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("unique") || msg.includes("duplicate")) {
      return jsonError("CONFLICT", "This course offering already exists for that section.", 409);
    }
    return jsonError("VALIDATION_ERROR", "Could not create offering (check foreign keys).", 400);
  }
}
