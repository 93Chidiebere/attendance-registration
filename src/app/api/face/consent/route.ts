import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { CURRENT_BIOMETRIC_POLICY_VERSION, recordFaceConsent } from "@/lib/face/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const consentSchema = z.object({
  mode: z.enum(["biometric_face", "non_biometric_alternative"]),
  policy_version: z.string().trim().min(2).max(64).default(CURRENT_BIOMETRIC_POLICY_VERSION),
});

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["student", "course_rep"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = consentSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid consent selection.", 400, {
      issues: parsed.error.issues,
    });
  }

  const consent = await recordFaceConsent(auth.ctx.db, {
    user: auth.ctx.user,
    mode: parsed.data.mode,
    policyVersion: parsed.data.policy_version,
    ip: getClientIp(req),
  });
  return jsonOk({ consent }, 201);
}
