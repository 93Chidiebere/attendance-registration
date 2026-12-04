import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { cancelClassSession, DomainError } from "@/lib/sessions/service";
import { CANCELLATION_REASON_CODES } from "@/lib/sessions/state-machine";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const cancelSchema = z.object({
  reason_code: z.enum(CANCELLATION_REASON_CODES),
  note: z.string().trim().max(500).optional(),
});

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  const parsed = cancelSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Provide a valid cancellation reason_code.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const result = await cancelClassSession(auth.ctx.db, {
      sessionId: id,
      reasonCode: parsed.data.reason_code,
      note: parsed.data.note,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk(result);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to cancel class session.", 500);
  }
}
