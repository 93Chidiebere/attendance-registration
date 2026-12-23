import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { decideReviewRecord } from "@/lib/review/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ recordId: string }>;
}

const decisionSchema = z.object({
  decision: z.enum(["present", "late", "rejected"]),
  note: z.string().trim().max(500).optional(),
});

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const { recordId } = await context.params;
  const body = await req.json().catch(() => null);
  const parsed = decisionSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(
      "VALIDATION_ERROR",
      "Provide decision: 'present', 'late', or 'rejected'.",
      400,
      { issues: parsed.error.issues },
    );
  }

  try {
    const record = await decideReviewRecord(auth.ctx.db, {
      recordId,
      decision: parsed.data.decision,
      note: parsed.data.note,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ record });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to save review decision.", 500);
  }
}
