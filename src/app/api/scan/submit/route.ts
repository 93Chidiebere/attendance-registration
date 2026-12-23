import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { submitAttendanceAttempt } from "@/lib/attendance/service";
import { getRuntimeConfig } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import {
  enforceDeviceAndIpRateLimit,
  rateLimitExceededResponse,
} from "@/lib/security/rate-limit";
import {
  recordRateLimitHit,
  recordScanSubmitMetric,
} from "@/lib/observability/metrics";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const faceFrameSchema = z.object({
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
});

const submitSchema = z.object({
  ticket_id: z.string().uuid(),
  device_id: z.string().trim().min(8).max(128),
  idempotency_key: z.string().trim().min(8).max(128).optional(),
  proximity: z
    .object({
      location_status: z.enum(["granted", "denied", "unavailable"]),
      lat: z.number().min(-90).max(90).nullable().optional(),
      lng: z.number().min(-180).max(180).nullable().optional(),
      accuracy_m: z.number().min(0).max(50000).nullable().optional(),
    })
    .optional(),
  face: z
    .object({
      challenge_id: z.string().uuid(),
      frames: z.array(faceFrameSchema).min(1).max(8),
    })
    .optional(),
});

export async function POST(req: NextRequest) {
  const startedAt = performance.now();
  const auth = await requireAuth(req, {
    allowedRoles: ["student", "course_rep"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = submitSchema.safeParse(body);
  if (!parsed.success) {
    recordScanSubmitMetric({
      durationMs: performance.now() - startedAt,
      ok: false,
      reason: "VALIDATION_ERROR",
    });
    return jsonError("VALIDATION_ERROR", "Invalid attendance submission payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  const ip = getClientIp(req);
  const cfg = await getRuntimeConfig(auth.ctx.db);
  const rl = await enforceDeviceAndIpRateLimit({
    endpoint: "scan_submit",
    rawDeviceId: parsed.data.device_id,
    ip,
    perDeviceLimit: cfg.ATTEMPT_RATE_LIMIT_PER_DEVICE,
  });

  if (!rl.allowed) {
    recordRateLimitHit("scan_submit");
    recordScanSubmitMetric({
      durationMs: performance.now() - startedAt,
      ok: false,
      reason: "RATE_LIMITED",
    });
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "security.rate_limited",
      entityType: "endpoint",
      entityId: "scan_submit",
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
    const prox = parsed.data.proximity;
    const face = parsed.data.face;
    const result = await submitAttendanceAttempt(auth.ctx.db, {
      ticketId: parsed.data.ticket_id,
      student: auth.ctx.user,
      rawDeviceId: parsed.data.device_id,
      ip,
      userAgent: req.headers.get("user-agent"),
      idempotencyKey: parsed.data.idempotency_key,
      proximity: prox
        ? {
            locationStatus: prox.location_status,
            lat: prox.lat ?? null,
            lng: prox.lng ?? null,
            accuracyM: prox.accuracy_m ?? null,
          }
        : undefined,
      face: face
        ? {
            challengeId: face.challenge_id,
            frames: face.frames,
          }
        : undefined,
    });
    recordScanSubmitMetric({
      durationMs: performance.now() - startedAt,
      ok: true,
      idempotent: result.idempotent,
    });
    return jsonOk(result, result.idempotent ? 200 : 201);
  } catch (err) {
    if (err instanceof DomainError) {
      recordScanSubmitMetric({
        durationMs: performance.now() - startedAt,
        ok: false,
        reason: err.code,
      });
      return jsonError(err.code, err.message, err.status, err.details);
    }
    recordScanSubmitMetric({
      durationMs: performance.now() - startedAt,
      ok: false,
      reason: "INTERNAL_ERROR",
      serverError: true,
    });
    return jsonError("INTERNAL_ERROR", "Could not record attendance.", 500);
  }
}
