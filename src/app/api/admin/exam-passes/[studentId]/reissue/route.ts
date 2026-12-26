import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { reissueOrLockStudentExamPass } from "@/lib/exams/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const reissueSchema = z.object({
  reissue_pass: z.boolean().optional(),
  photo_locked: z.boolean().optional(),
});

interface RouteContext {
  params: Promise<{ studentId: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { studentId } = await context.params;
  const body = await req.json().catch(() => ({}));
  const parsed = reissueSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid reissue payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const profile = await reissueOrLockStudentExamPass(auth.ctx.db, {
      studentId,
      reissuePass: parsed.data.reissue_pass,
      photoLocked: parsed.data.photo_locked,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk(profile);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not update student exam pass.", 500);
  }
}
