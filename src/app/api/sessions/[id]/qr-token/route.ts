import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Polling fallback endpoint for the lecturer QR display (Section 8).
 * Never caches responses and never exposes session_secret.
 */
export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["lecturer", "hod", "admin"] });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const snapshot = await issueSessionQrSnapshot(auth.ctx.db, {
      sessionId: id,
      user: auth.ctx.user,
    });
    const res = jsonOk(snapshot);
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    return res;
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to issue QR token.", 500);
  }
}
