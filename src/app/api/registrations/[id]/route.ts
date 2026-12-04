import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existing = await auth.ctx.db.query("SELECT * FROM registrations WHERE id = $1", [id]);
  const before = existing.rows[0];
  if (!before) return jsonError("NOT_FOUND", "Registration not found.", 404);

  await auth.ctx.db.query("DELETE FROM registrations WHERE id = $1", [id]);
  await writeAuditLog(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    action: "registration.delete",
    entityType: "registration",
    entityId: id,
    before,
    ip: getClientIp(req),
  });
  return jsonOk({ deleted: true });
}
