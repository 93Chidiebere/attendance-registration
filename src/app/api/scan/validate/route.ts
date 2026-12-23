import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { validateScanToken } from "@/lib/attendance/service";
import { getRuntimeConfig } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import {
  enforceDeviceAndIpRateLimit,
  rateLimitExceededResponse,
} from "@/lib/security/rate-limit";
import {
  recordRateLimitHit,
  recordScanValidateMetric,
} from "@/lib/observability/metrics";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const validateSchema = z.object({
  token: z.string().trim().min(10).max(512),
  device_id: z.string().trim().min(8).max(128),
});

export async function POST(req: NextRequest) {
  const startedAt = performance.now();
  const auth = await requireAuth(req, {
    allowedRoles: ["student", "course_rep"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = validateSchema.safeParse(body);
  if (!parsed.success) {
    recordScanValidateMetric({
      durationMs: performance.now() - startedAt,
      ok: false,
      reason: "VALIDATION_ERROR",
    });
    return jsonError(
      "VALIDATION_ERROR",
      "Please scan a valid classroom QR code.",
      400,
      { issues: parsed.error.issues },
    );
  }

  const ip = getClientIp(req);
  const cfg = await getRuntimeConfig(auth.ctx.db);
  const rl = await enforceDeviceAndIpRateLimit({
    endpoint: "scan_validate",
    rawDeviceId: parsed.data.device_id,
    ip,
    perDeviceLimit: cfg.ATTEMPT_RATE_LIMIT_PER_DEVICE,
  });

  if (!rl.allowed) {
    recordRateLimitHit("scan_validate");
    recordScanValidateMetric({
      durationMs: performance.now() - startedAt,
      ok: false,
      reason: "RATE_LIMITED",
    });
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "security.rate_limited",
      entityType: "endpoint",
      entityId: "scan_validate",
      after: {
        scope: rl.scope,
        limit: rl.result.limit,
        retryAfterSec: rl.result.retryAfterSec,
      },
      ip,
    });
    return rateLimitExceededResponse(rl.result);
  }

  try {
    const result = await validateScanToken(auth.ctx.db, {
      token: parsed.data.token,
      student: auth.ctx.user,
      rawDeviceId: parsed.data.device_id,
      ip,
    });
    recordScanValidateMetric({
      durationMs: performance.now() - startedAt,
      ok: true,
    });
    return jsonOk(result);
  } catch (err) {
    if (err instanceof DomainError) {
      recordScanValidateMetric({
        durationMs: performance.now() - startedAt,
        ok: false,
        reason: err.code,
      });
      return jsonError(err.code, err.message, err.status, err.details);
    }
    recordScanValidateMetric({
      durationMs: performance.now() - startedAt,
      ok: false,
      reason: "INTERNAL_ERROR",
      serverError: true,
    });
    return jsonError("INTERNAL_ERROR", "Could not validate scan token.", 500);
  }
}
