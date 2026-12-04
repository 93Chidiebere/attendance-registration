import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError, openAdhocUnauthorisedSession } from "@/lib/sessions/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const adhocSchema = z.object({
  offering_id: z.string().uuid(),
  venue_id: z.string().uuid(),
  duration_minutes: z.coerce.number().int().min(15).max(240).default(60),
  note: z.string().trim().max(500).optional(),
});

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = adhocSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid ad-hoc session payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const session = await openAdhocUnauthorisedSession(auth.ctx.db, {
      offeringId: parsed.data.offering_id,
      venueId: parsed.data.venue_id,
      durationMinutes: parsed.data.duration_minutes,
      note: parsed.data.note,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ session, flaggedUnauthorised: true }, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to open ad-hoc session.", 500);
  }
}
