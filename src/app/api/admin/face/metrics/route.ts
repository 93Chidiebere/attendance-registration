import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { getFaceMetricsForAdmin } from "@/lib/face/service";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin", "auditor"] });
  if (!auth.ok) return auth.response;

  const metrics = await getFaceMetricsForAdmin(auth.ctx.db);
  return jsonOk(metrics);
}
