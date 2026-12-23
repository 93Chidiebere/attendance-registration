import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { runEarlyWarningSweep } from "@/lib/notifications/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const schema = z
  .object({
    department_id: z.string().uuid().optional(),
    min_held_sessions: z.coerce.number().int().min(1).max(20).optional(),
  })
  .optional()
  .default({});

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const raw = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid early-warning sweep parameters.", 400);
  }

  try {
    const summary = await runEarlyWarningSweep(auth.ctx.db, {
      actor: auth.ctx.user,
      ip: getClientIp(req),
      departmentId: parsed.data.department_id,
      minHeldSessions: parsed.data.min_held_sessions,
    });
    return jsonOk({ dispatched: true, ...summary });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to run early-warning notifications.", 500);
  }
}
