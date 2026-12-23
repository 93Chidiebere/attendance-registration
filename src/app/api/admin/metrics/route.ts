import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { getOperationalMetrics } from "@/lib/observability/metrics";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/metrics
 * Operational telemetry: scan latency percentiles, rejection reasons, rate-limit blocks,
 * error-rate alert state, face score summary, and per-venue failure rates (Section 18).
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  try {
    const metrics = await getOperationalMetrics(auth.ctx.db);
    return jsonOk(metrics);
  } catch {
    return jsonError("INTERNAL_ERROR", "Could not compute operational metrics.", 500);
  }
}
