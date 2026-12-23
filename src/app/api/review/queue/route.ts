import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { getReviewQueue } from "@/lib/review/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const statusParam = req.nextUrl.searchParams.get("status");
  const status =
    statusParam === "rejected" || statusParam === "all" ? statusParam : "pending_review";

  try {
    const items = await getReviewQueue(auth.ctx.db, auth.ctx.user, { status });
    return jsonOk({ status, items });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to load review queue.", 500);
  }
}
