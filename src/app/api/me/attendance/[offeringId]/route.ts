import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { getStudentOfferingAttendance } from "@/lib/attendance/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ offeringId: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["student", "course_rep"] });
  if (!auth.ok) return auth.response;

  const { offeringId } = await context.params;
  try {
    const detail = await getStudentOfferingAttendance(
      auth.ctx.db,
      auth.ctx.user.id,
      offeringId,
    );
    return jsonOk(detail);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to load course attendance.", 500);
  }
}
