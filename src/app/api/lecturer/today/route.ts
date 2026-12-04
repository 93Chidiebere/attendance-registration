import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { getInstitutionBranding } from "@/lib/env";
import { toInstitutionWallClock } from "@/lib/sessions/state-machine";
import { PUBLIC_SESSION_COLUMNS } from "@/lib/sessions/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
  });
  if (!auth.ok) return auth.response;

  const timezone = getInstitutionBranding().timezone;
  const dateParam = req.nextUrl.searchParams.get("date");
  if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    return jsonError("VALIDATION_ERROR", "date query parameter must use YYYY-MM-DD.", 400);
  }

  const targetDate = dateParam ?? toInstitutionWallClock(new Date(), timezone).dateStr;
  const { user, db } = auth.ctx;

  // Lecturer sees strictly their own assigned sessions (including team-taught offerings)
  const res = await db.query(
    `SELECT ${PUBLIC_SESSION_COLUMNS}
       FROM class_sessions cs
       JOIN course_offerings co ON co.id = cs.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN venues v ON v.id = cs.venue_id
       JOIN users u ON u.id = cs.lecturer_id
      WHERE cs.session_date = $1::date
        AND (
          cs.lecturer_id = $2
          OR EXISTS (
            SELECT 1 FROM offering_lecturers ol
             WHERE ol.offering_id = cs.offering_id AND ol.lecturer_id = $2
          )
        )
      ORDER BY cs.scheduled_start ASC`,
    [targetDate, user.id],
  );

  return jsonOk({
    date: targetDate,
    timezone,
    serverTimeUtc: new Date().toISOString(),
    sessions: res.rows,
  });
}
