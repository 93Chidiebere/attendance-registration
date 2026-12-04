import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { slotUpdateSchema } from "@/lib/academics/validators";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existing = await auth.ctx.db.query("SELECT * FROM timetable_slots WHERE id = $1", [id]);
  const before = existing.rows[0];
  if (!before) return jsonError("NOT_FOUND", "Timetable slot not found.", 404);

  const body = await req.json().catch(() => null);
  const parsed = slotUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid slot update.", 400, {
      issues: parsed.error.issues,
    });
  }

  const u = parsed.data;
  try {
    const res = await auth.ctx.db.query(
      `UPDATE timetable_slots
          SET venue_id = COALESCE($2, venue_id),
              lecturer_id = COALESCE($3, lecturer_id),
              weekday = COALESCE($4, weekday),
              start_time = COALESCE($5::time, start_time),
              end_time = COALESCE($6::time, end_time),
              valid_from = COALESCE($7::date, valid_from),
              valid_to = COALESCE($8::date, valid_to)
        WHERE id = $1
        RETURNING id, offering_id, venue_id, lecturer_id, weekday,
                  start_time::text AS start_time, end_time::text AS end_time,
                  valid_from::text AS valid_from, valid_to::text AS valid_to`,
      [
        id,
        u.venue_id ?? null,
        u.lecturer_id ?? null,
        u.weekday ?? null,
        u.start_time ?? null,
        u.end_time ?? null,
        u.valid_from ?? null,
        u.valid_to ?? null,
      ],
    );
    const after = res.rows[0]!;
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "slot.update",
      entityType: "timetable_slot",
      entityId: id,
      before,
      after,
      ip: getClientIp(req),
    });
    return jsonOk({ slot: after });
  } catch {
    return jsonError("VALIDATION_ERROR", "Could not update timetable slot (check times/dates).", 400);
  }
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existing = await auth.ctx.db.query("SELECT * FROM timetable_slots WHERE id = $1", [id]);
  const before = existing.rows[0];
  if (!before) return jsonError("NOT_FOUND", "Timetable slot not found.", 404);

  await auth.ctx.db.query("DELETE FROM timetable_slots WHERE id = $1", [id]);
  await writeAuditLog(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    action: "slot.delete",
    entityType: "timetable_slot",
    entityId: id,
    before,
    ip: getClientIp(req),
  });
  return jsonOk({ deleted: true });
}
