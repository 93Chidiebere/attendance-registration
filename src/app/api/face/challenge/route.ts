import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { issueLivenessChallenge } from "@/lib/face/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const challengeSchema = z.object({
  purpose: z.enum(["enrol", "scan"]).default("enrol"),
  ticket_id: z.string().uuid().optional(),
});

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["student", "course_rep"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => ({}));
  const parsed = challengeSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid liveness challenge request.", 400);
  }

  const challenge = await issueLivenessChallenge(auth.ctx.db, {
    userId: auth.ctx.user.id,
    purpose: parsed.data.purpose,
    ticketId: parsed.data.ticket_id ?? null,
  });

  return jsonOk({ challenge }, 201);
}
