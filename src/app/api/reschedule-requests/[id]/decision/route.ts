import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { decideRescheduleRequest, DomainError } from "@/lib/sessions/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const decisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  decision_note: z.string().trim().max(500).optional(),
});

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  const parsed = decisionSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Provide decision: 'approved' or 'rejected'.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const result = await decideRescheduleRequest(auth.ctx.db, {
      requestId: id,
      decision: parsed.data.decision,
      decisionNote: parsed.data.decision_note,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk(result);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to process reschedule decision.", 500);
  }
}
