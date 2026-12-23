import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { markNotificationRead } from "@/lib/notifications/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const updated = await markNotificationRead(auth.ctx.db, id, auth.ctx.user.id);
  if (!updated) {
    return jsonError("NOT_FOUND", "Notification not found.", 404);
  }
  return jsonOk({ read: true });
}
