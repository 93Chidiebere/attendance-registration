import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { recordExamAdmission } from "@/lib/exams/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const admitSchema = z.object({
  student_id: z.string().uuid(),
  decision: z.enum(["admitted", "denied"]).default("admitted"),
  booklet_or_seat_no: z.string().trim().max(64).optional(),
  override_reason: z.string().trim().max(400).optional(),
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
  const parsed = admitSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid exam admission payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const result = await recordExamAdmission(auth.ctx.db, {
      examSessionId: id,
      studentId: parsed.data.student_id,
      decision: parsed.data.decision,
      bookletOrSeatNo: parsed.data.booklet_or_seat_no,
      overrideReason: parsed.data.override_reason,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk(result, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not record exam attendance.", 500);
  }
}
