import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { reportLecturerAbsent } from "@/lib/governance/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const schema = z.object({
  proximity: z
    .object({
      location_status: z.enum(["granted", "denied", "unavailable"]),
      lat: z.number().min(-90).max(90).nullable().optional(),
      lng: z.number().min(-180).max(180).nullable().optional(),
      accuracy_m: z.number().min(0).max(50000).nullable().optional(),
    })
    .default({ location_status: "unavailable" }),
});

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["student", "course_rep"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid proximity payload.", 400);
  }

  try {
    const prox = parsed.data.proximity;
    const result = await reportLecturerAbsent(auth.ctx.db, {
      sessionId: id,
      student: auth.ctx.user,
      ip: getClientIp(req),
      proximity: {
        locationStatus: prox.location_status,
        lat: prox.lat ?? null,
        lng: prox.lng ?? null,
        accuracyM: prox.accuracy_m ?? null,
      },
    });
    return jsonOk(result, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not record lecturer absence report.", 500);
  }
}
