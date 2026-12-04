import { NextRequest } from "next/server";
import { canReadOffering, requireAuth } from "@/lib/auth/rbac";
import { getRuntimeConfig } from "@/lib/config/service";
import { getOfferingRosterView } from "@/lib/academics/queries";
import { offeringUpdateSchema } from "@/lib/academics/validators";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const runtimeCfg = await getRuntimeConfig(auth.ctx.db);
  const allowed = await canReadOffering(
    auth.ctx.db,
    auth.ctx.user,
    id,
    runtimeCfg.COURSE_REP_ENABLED,
  );
  if (!allowed) {
    return jsonError("FORBIDDEN", "You do not have access to this course offering.", 403);
  }

  const roster = await getOfferingRosterView(auth.ctx.db, id);
  if (!roster) {
    return jsonError("NOT_FOUND", "Course offering not found.", 404);
  }
  return jsonOk(roster);
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existing = await auth.ctx.db.query("SELECT * FROM course_offerings WHERE id = $1", [id]);
  const before = existing.rows[0];
  if (!before) return jsonError("NOT_FOUND", "Course offering not found.", 404);

  const body = await req.json().catch(() => null);
  const parsed = offeringUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid offering update.", 400, {
      issues: parsed.error.issues,
    });
  }

  const u = parsed.data;
  const after = await auth.ctx.db.transaction(async (tx) => {
    const res = await tx.query(
      `UPDATE course_offerings
          SET section = COALESCE($2, section),
              status = COALESCE($3, status)
        WHERE id = $1
        RETURNING id, course_id, session_id, semester_id, section, status, created_at, updated_at`,
      [id, u.section ?? null, u.status ?? null],
    );
    if (u.lecturer_ids) {
      await tx.query("DELETE FROM offering_lecturers WHERE offering_id = $1", [id]);
      for (let i = 0; i < u.lecturer_ids.length; i++) {
        await tx.query(
          `INSERT INTO offering_lecturers (offering_id, lecturer_id, role)
           VALUES ($1, $2, $3)`,
          [id, u.lecturer_ids[i], i === 0 ? "lead" : "co_lecturer"],
        );
      }
    }
    const updated = res.rows[0]!;
    await writeAuditLog(tx, {
      actorId: auth.ctx.user.id,
      action: "offering.update",
      entityType: "course_offering",
      entityId: id,
      before,
      after: { ...updated, ...(u.lecturer_ids ? { lecturer_ids: u.lecturer_ids } : {}) },
      ip: getClientIp(req),
    });
    return updated;
  });

  return jsonOk({ offering: after });
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existing = await auth.ctx.db.query("SELECT * FROM course_offerings WHERE id = $1", [id]);
  const before = existing.rows[0];
  if (!before) return jsonError("NOT_FOUND", "Course offering not found.", 404);

  await auth.ctx.db.query("DELETE FROM course_offerings WHERE id = $1", [id]);
  await writeAuditLog(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    action: "offering.delete",
    entityType: "course_offering",
    entityId: id,
    before,
    ip: getClientIp(req),
  });
  return jsonOk({ deleted: true });
}
