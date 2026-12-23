import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { queryAuditLog } from "@/lib/reports/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin", "auditor"] });
  if (!auth.ok) return auth.response;

  const sp = req.nextUrl.searchParams;
  const action = sp.get("action") ?? undefined;
  const entityType = sp.get("entityType") ?? undefined;
  const limitRaw = sp.get("limit");
  const limit = limitRaw && Number.isInteger(Number(limitRaw)) ? Number(limitRaw) : 100;

  try {
    const entries = await queryAuditLog(auth.ctx.db, auth.ctx.user, {
      action,
      entityType,
      limit,
    });
    return jsonOk({ entries });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to query audit log.", 500);
  }
}
