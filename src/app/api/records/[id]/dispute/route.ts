import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { submitAttendanceDispute } from "@/lib/governance/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const schema = z.object({
  note: z.string().trim().max(500).optional(),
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
    return jsonError("VALIDATION_ERROR", "Invalid dispute note.", 400);
  }

  try {
    const dispute = await submitAttendanceDispute(auth.ctx.db, {
      recordId: id,
      note: parsed.data.note,
      student: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ dispute }, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to submit dispute.", 500);
  }
}
