import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError, generateSessionsForDateRange } from "@/lib/sessions/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const generateSchema = z.object({
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
});

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = generateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Provide valid fromDate and toDate (YYYY-MM-DD).", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const result = await generateSessionsForDateRange(auth.ctx.db, {
      fromDate: parsed.data.fromDate,
      toDate: parsed.data.toDate,
      actorId: auth.ctx.user.id,
      ip: getClientIp(req),
    });
    return jsonOk({ generated: true, ...result }, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to generate class sessions.", 500);
  }
}
