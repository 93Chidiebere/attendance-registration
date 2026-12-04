import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError, openClassSession } from "@/lib/sessions/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const openBodySchema = z
  .object({
    forceUnauthorised: z.boolean().optional().default(false),
  })
  .optional()
  .default({ forceUnauthorised: false });

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const rawBody = await req.json().catch(() => ({}));
  const parsed = openBodySchema.safeParse(rawBody);
  const forceUnauthorised = parsed.success ? parsed.data.forceUnauthorised : false;

  try {
    const session = await openClassSession(auth.ctx.db, {
      sessionId: id,
      actor: auth.ctx.user,
      ip: getClientIp(req),
      forceUnauthorised,
    });
    return jsonOk({ session });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to open class session.", 500);
  }
}
