import { NextRequest } from "next/server";
import { clearSessionCookie, readSessionFromRequest } from "@/lib/auth/session";
import { clearCsrfCookie, verifyCsrfFromRequest } from "@/lib/auth/csrf";
import { writeAuditLog } from "@/lib/audit/logger";
import { getDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!verifyCsrfFromRequest(req)) {
    return jsonError("CSRF_INVALID", "Invalid or missing CSRF token.", 403);
  }

  const session = readSessionFromRequest(req);
  const ip = getClientIp(req);

  if (session) {
    try {
      const db = getDb();
      if (db.driver === "pglite") {
        await runMigrations(db);
      }
      await writeAuditLog(db, {
        actorId: session.sub,
        action: "auth.logout",
        entityType: "user",
        entityId: session.sub,
        after: { role: session.role },
        ip,
      });
      logger.info({ action: "auth.logout", role: session.role }, "User logged out");
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.message : "unknown" }, "Failed to audit logout");
    }
  }

  const res = jsonOk({ loggedOut: true });
  clearSessionCookie(res);
  clearCsrfCookie(res);
  return res;
}
