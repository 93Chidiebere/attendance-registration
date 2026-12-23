import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { enrolStudentFace } from "@/lib/face/service";
import { getRuntimeConfig } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/security/rate-limit";
import { recordRateLimitHit } from "@/lib/observability/metrics";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const enrolSchema = z.object({
  challenge_id: z.string().uuid(),
  frames: z
    .array(
      z.object({
        dataBase64: z.string().min(8).max(400_000),
        capturedAtMs: z.number().finite(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        clientMetrics: z
          .object({
            eyeAspectRatio: z.number().optional(),
            yawDeg: z.number().optional(),
            lumaVariance: z.number().optional(),
            moireScore: z.number().optional(),
            brightness: z.number().optional(),
          })
          .optional(),
      }),
    )
    .min(1)
    .max(8),
});

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["student", "course_rep"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const ip = getClientIp(req);
  const cfg = await getRuntimeConfig(auth.ctx.db);
  const rl = await checkRateLimit({
    key: `face_enrol:user:${auth.ctx.user.id}`,
    limit: cfg.ATTEMPT_RATE_LIMIT_PER_DEVICE,
  });

  if (!rl.allowed) {
    recordRateLimitHit("face_enrol");
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "security.rate_limited",
      entityType: "endpoint",
      entityId: "face_enrol",
      after: { limit: rl.limit, retryAfterSec: rl.retryAfterSec },
      ip,
    });
    return rateLimitExceededResponse(
      rl,
      "Too many face enrolment attempts. Please wait a moment and try again.",
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = enrolSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid face enrolment payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const result = await enrolStudentFace(auth.ctx.db, {
      user: auth.ctx.user,
      challengeId: parsed.data.challenge_id,
      frames: parsed.data.frames,
      ip,
    });
    return jsonOk(result, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Face enrolment failed.", 500);
  }
}
