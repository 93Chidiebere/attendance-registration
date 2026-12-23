import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { listUserNotifications } from "@/lib/notifications/service";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;

  const notifications = await listUserNotifications(auth.ctx.db, auth.ctx.user.id);
  const unreadCount = notifications.filter((n) => n.read_at === null).length;
  return jsonOk({ unreadCount, notifications });
}
