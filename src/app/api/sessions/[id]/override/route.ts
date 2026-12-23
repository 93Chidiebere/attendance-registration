import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { OVERRIDE_REASON_CODES, requestManualOverride } from "@/lib/governance/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const overrideSchema = z.object({
  student_id_or_matric: z.string().trim().min(3).max(80),
  reason_code: z.enum(OVERRIDE_REASON_CODES),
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
  const parsed = overrideSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(
      "VALIDATION_ERROR",
      "Provide a single student_id_or_matric and valid reason_code (bulk overrides are prohibited).",
      400,
      { issues: parsed.error.issues },
    );
  }

  try {
    const result = await requestManualOverride(auth.ctx.db, {
      sessionId: id,
      studentIdOrMatric: parsed.data.student_id_or_matric,
      reasonCode: parsed.data.reason_code,
      note: parsed.data.note,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk(result, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to process manual override.", 500);
  }
}
