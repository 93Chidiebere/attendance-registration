import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { decideDispute } from "@/lib/governance/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const schema = z.object({
  decision: z.enum(["resolved_present", "resolved_late", "rejected"]),
  decision_note: z.string().trim().max(500).optional(),
});

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return jsonError(
      "VALIDATION_ERROR",
      "Provide decision: 'resolved_present', 'resolved_late', or 'rejected'.",
      400,
    );
  }

  try {
    const dispute = await decideDispute(auth.ctx.db, {
      disputeId: id,
      decision: parsed.data.decision,
      decisionNote: parsed.data.decision_note,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ dispute });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to resolve dispute.", 500);
  }
}
