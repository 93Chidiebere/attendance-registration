import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { lookupStudentForExam } from "@/lib/exams/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const lookupSchema = z.object({
  token_or_matric: z.string().trim().min(3).max(512),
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
  const parsed = lookupSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Scan a valid printed Student Exam QR Pass or enter matric number.", 400);
  }

  try {
    const result = await lookupStudentForExam(auth.ctx.db, {
      examSessionId: id,
      rawTokenOrMatric: parsed.data.token_or_matric,
      actor: auth.ctx.user,
    });
    return jsonOk(result);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not verify student exam pass.", 500);
  }
}
