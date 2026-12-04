import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { courseUpdateSchema } from "@/lib/academics/validators";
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
  const existing = await auth.ctx.db.query("SELECT * FROM courses WHERE id = $1", [id]);
  const before = existing.rows[0];
  if (!before) return jsonError("NOT_FOUND", "Course not found.", 404);

  const body = await req.json().catch(() => null);
  const parsed = courseUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid course update.", 400, {
      issues: parsed.error.issues,
    });
  }

  const u = parsed.data;
  const res = await auth.ctx.db.query(
    `UPDATE courses
        SET code = COALESCE($2, code),
            title = COALESCE($3, title),
            units = COALESCE($4, units),
            level = COALESCE($5, level),
            department_id = COALESCE($6, department_id),
            is_general = COALESCE($7, is_general)
      WHERE id = $1
      RETURNING id, code, title, units, level, department_id, is_general, created_at, updated_at`,
    [
      id,
      u.code ?? null,
      u.title ?? null,
      u.units ?? null,
      u.level ?? null,
      u.department_id ?? null,
      u.is_general ?? null,
    ],
  );
  const after = res.rows[0]!;
  await writeAuditLog(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    action: "course.update",
    entityType: "course",
    entityId: id,
    before,
    after,
    ip: getClientIp(req),
  });
  return jsonOk({ course: after });
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existing = await auth.ctx.db.query("SELECT * FROM courses WHERE id = $1", [id]);
  const before = existing.rows[0];
  if (!before) return jsonError("NOT_FOUND", "Course not found.", 404);

  try {
    await auth.ctx.db.query("DELETE FROM courses WHERE id = $1", [id]);
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "course.delete",
      entityType: "course",
      entityId: id,
      before,
      ip: getClientIp(req),
    });
    return jsonOk({ deleted: true });
  } catch {
    return jsonError("CONFLICT", "Cannot delete a course that has active offerings.", 409);
  }
}
