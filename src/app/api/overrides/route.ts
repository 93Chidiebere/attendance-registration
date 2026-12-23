import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { listManualOverrides } from "@/lib/governance/service";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const overrides = await listManualOverrides(auth.ctx.db, auth.ctx.user);
  return jsonOk({ overrides });
}
