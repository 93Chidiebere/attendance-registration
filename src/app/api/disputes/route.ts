import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { listDisputes } from "@/lib/governance/service";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;

  const disputes = await listDisputes(auth.ctx.db, auth.ctx.user);
  return jsonOk({ disputes });
}
