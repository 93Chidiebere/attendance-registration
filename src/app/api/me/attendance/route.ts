import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { getStudentAttendanceOverview } from "@/lib/attendance/service";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["student", "course_rep"] });
  if (!auth.ok) return auth.response;

  const overview = await getStudentAttendanceOverview(auth.ctx.db, auth.ctx.user.id);
  return jsonOk(overview);
}
