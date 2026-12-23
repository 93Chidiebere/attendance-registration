import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { decideFaceEnrolment } from "@/lib/face/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ studentId: string }>;
}

const schema = z.object({
  decision: z.enum(["active", "revoked"]),
});

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { studentId } = await context.params;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Provide decision: 'active' or 'revoked'.", 400);
  }

  try {
    const updated = await decideFaceEnrolment(auth.ctx.db, {
      studentId,
      decision: parsed.data.decision,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ template: updated });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not update face enrolment.", 500);
  }
}
