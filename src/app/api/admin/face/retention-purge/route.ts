import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { purgeExpiredFaceCaptures } from "@/lib/face/service";
import { getClientIp } from "@/lib/request";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const result = await purgeExpiredFaceCaptures(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    ip: getClientIp(req),
  });
  return jsonOk({ purged: true, ...result });
}
