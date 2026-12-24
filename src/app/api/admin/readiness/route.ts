import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { evaluatePilotReadiness } from "@/lib/ops/readiness";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/readiness
 * Pre-flight pilot readiness verification report (Phase 10).
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  try {
    const report = await evaluatePilotReadiness(auth.ctx.db);
    return jsonOk(report);
  } catch {
    return jsonError("INTERNAL_ERROR", "Could not evaluate pilot readiness.", 500);
  }
}
