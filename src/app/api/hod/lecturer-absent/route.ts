import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { getAggregatedLecturerAbsentEvidence } from "@/lib/governance/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  try {
    const evidence = await getAggregatedLecturerAbsentEvidence(auth.ctx.db, auth.ctx.user);
    return jsonOk({ evidence });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to load absence evidence.", 500);
  }
}
