import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { updateExamSessionState } from "@/lib/exams/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const stateSchema = z.object({
  state: z.enum(["open", "closed"]),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  const parsed = stateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "State must be 'open' or 'closed'.", 400);
  }

  try {
    const exam = await updateExamSessionState(auth.ctx.db, {
      examSessionId: id,
      nextState: parsed.data.state,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ exam });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not update exam session state.", 500);
  }
}
