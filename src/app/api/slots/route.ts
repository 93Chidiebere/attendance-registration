import { NextRequest } from "next/server";
import { getUserDepartmentScopes, requireAuth } from "@/lib/auth/rbac";
import { slotCreateSchema } from "@/lib/academics/validators";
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
  const baseSelect = `
    SELECT ts.id, ts.offering_id, ts.venue_id, ts.lecturer_id,
           ts.weekday, ts.start_time::text AS start_time, ts.end_time::text AS end_time,
           ts.valid_from::text AS valid_from, ts.valid_to::text AS valid_to,
           c.code AS course_code, c.title AS course_title, co.section,
           v.name AS venue_name, v.building AS venue_building,
           u.name AS lecturer_name, u.matric_or_staff_no AS lecturer_staff_no
      FROM timetable_slots ts
      JOIN course_offerings co ON co.id = ts.offering_id
      JOIN courses c ON c.id = co.course_id
      JOIN venues v ON v.id = ts.venue_id
      JOIN users u ON u.id = ts.lecturer_id`;

  if (user.role === "admin" || user.role === "auditor") {
    const res = await db.query(
      `${baseSelect} ORDER BY ts.weekday ASC, ts.start_time ASC, c.code ASC`,
    );
    return jsonOk({ slots: res.rows });
  }

  if (user.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, user.id);
    if (deptIds.length === 0) return jsonOk({ slots: [] });
    const res = await db.query(
      `${baseSelect} WHERE c.department_id = ANY($1::uuid[])
       ORDER BY ts.weekday ASC, ts.start_time ASC, c.code ASC`,
      [deptIds],
    );
    return jsonOk({ slots: res.rows });
  }

  // Lecturer: strictly own timetable slots
  const res = await db.query(
    `${baseSelect} WHERE ts.lecturer_id = $1
     ORDER BY ts.weekday ASC, ts.start_time ASC, c.code ASC`,
    [user.id],
  );
  return jsonOk({ slots: res.rows });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = slotCreateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid timetable slot details.", 400, {
      issues: parsed.error.issues,
    });
  }

  const s = parsed.data;
  // Detect venue double-booking on overlapping dates/times
  const clashRes = await auth.ctx.db.query<{ id: string }>(
    `SELECT id FROM timetable_slots
      WHERE venue_id = $1
        AND weekday = $2
        AND valid_from <= $6::date AND valid_to >= $5::date
        AND start_time < $4::time AND end_time > $3::time`,
    [s.venue_id, s.weekday, s.start_time, s.end_time, s.valid_from, s.valid_to],
  );
  if (clashRes.rows.length > 0) {
    return jsonError(
      "CONFLICT",
      "This venue already has an overlapping timetable slot during that time window.",
      409,
    );
  }

  const res = await auth.ctx.db.query<{ id: string }>(
    `INSERT INTO timetable_slots (offering_id, venue_id, lecturer_id, weekday, start_time, end_time, valid_from, valid_to)
     VALUES ($1, $2, $3, $4, $5::time, $6::time, $7::date, $8::date)
     RETURNING id, offering_id, venue_id, lecturer_id, weekday,
               start_time::text AS start_time, end_time::text AS end_time,
               valid_from::text AS valid_from, valid_to::text AS valid_to`,
    [
      s.offering_id,
      s.venue_id,
      s.lecturer_id,
      s.weekday,
      s.start_time,
      s.end_time,
      s.valid_from,
      s.valid_to,
    ],
  );

  const created = res.rows[0]!;
  await writeAuditLog(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    action: "slot.create",
    entityType: "timetable_slot",
    entityId: created.id,
    after: created as unknown as Record<string, unknown>,
    ip: getClientIp(req),
  });

  return jsonOk({ slot: created }, 201);
}
