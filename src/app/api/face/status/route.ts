import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { getStudentFaceStatus } from "@/lib/face/service";
import { jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["student", "course_rep"] });
  if (!auth.ok) return auth.response;

  const status = await getStudentFaceStatus(auth.ctx.db, auth.ctx.user.id);
  return jsonOk(status);
}
