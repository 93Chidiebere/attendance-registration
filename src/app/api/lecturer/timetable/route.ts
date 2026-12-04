import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { PUBLIC_SESSION_COLUMNS } from "@/lib/sessions/service";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
  });
  if (!auth.ok) return auth.response;

  const { user, db } = auth.ctx;

  const [slotsRes, upcomingRes] = await Promise.all([
    db.query(
      `SELECT ts.id, ts.offering_id, ts.venue_id, ts.lecturer_id,
              ts.weekday, ts.start_time::text AS start_time, ts.end_time::text AS end_time,
              ts.valid_from::text AS valid_from, ts.valid_to::text AS valid_to,
              c.code AS course_code, c.title AS course_title, co.section,
              v.name AS venue_name, v.building AS venue_building
         FROM timetable_slots ts
         JOIN course_offerings co ON co.id = ts.offering_id
         JOIN courses c ON c.id = co.course_id
         JOIN venues v ON v.id = ts.venue_id
        WHERE ts.lecturer_id = $1
           OR EXISTS (
             SELECT 1 FROM offering_lecturers ol
              WHERE ol.offering_id = ts.offering_id AND ol.lecturer_id = $1
           )
        ORDER BY ts.weekday ASC, ts.start_time ASC`,
      [user.id],
    ),
    db.query(
      `SELECT ${PUBLIC_SESSION_COLUMNS}
         FROM class_sessions cs
         JOIN course_offerings co ON co.id = cs.offering_id
         JOIN courses c ON c.id = co.course_id
         JOIN venues v ON v.id = cs.venue_id
         JOIN users u ON u.id = cs.lecturer_id
        WHERE (
          cs.lecturer_id = $1
          OR EXISTS (
            SELECT 1 FROM offering_lecturers ol
             WHERE ol.offering_id = cs.offering_id AND ol.lecturer_id = $1
          )
        )
        ORDER BY cs.scheduled_start ASC
        LIMIT 50`,
      [user.id],
    ),
  ]);

  return jsonOk({
    slots: slotsRes.rows,
    sessions: upcomingRes.rows,
  });
}
