import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { getSessionAttendanceForStaff } from "@/lib/attendance/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const result = await getSessionAttendanceForStaff(auth.ctx.db, id, auth.ctx.user);
    return jsonOk(result);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to load session attendance.", 500);
  }
}
