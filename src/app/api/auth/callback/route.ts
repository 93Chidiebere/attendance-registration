import { NextRequest, NextResponse } from "next/server";
import { getAuthAdapter } from "@/lib/auth/mock-sso";
import { attachSessionCookie, createSessionToken } from "@/lib/auth/session";
import { attachCsrfCookie, generateCsrfToken } from "@/lib/auth/csrf";
import { upsertUserFromIdentity } from "@/lib/auth/users";
import { writeAuditLog } from "@/lib/audit/logger";
import { getDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { getClientIp } from "@/lib/request";
import { jsonError } from "@/lib/api/errors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const adapter = getAuthAdapter();
    const { identity, returnTo } = await adapter.resolveCallback(req.nextUrl.searchParams);

    const db = getDb();
    if (db.driver === "pglite") {
      await runMigrations(db);
    }

    const user = await upsertUserFromIdentity(db, identity);

    if (user.status !== "active") {
      return jsonError("FORBIDDEN", "Your account is not active. Contact the Registrar.", 403);
    }

    const ip = getClientIp(req);
    await writeAuditLog(db, {
      actorId: user.id,
      action: "auth.login",
      entityType: "user",
      entityId: user.id,
      after: {
        role: user.role,
        provider: adapter.providerName,
      },
      ip,
    });

    const sessionToken = createSessionToken(user);
    const csrfToken = generateCsrfToken();

    const destination = new URL(returnTo, req.nextUrl.origin);
    const res = NextResponse.redirect(destination, { status: 302 });
    attachSessionCookie(res, sessionToken);
    attachCsrfCookie(res, csrfToken);

    logger.info({ action: "auth.login", role: user.role, provider: adapter.providerName }, "User logged in");
    return res;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : "unknown" }, "SSO callback rejected");
    return jsonError("UNAUTHENTICATED", "Sign-in could not be verified. Please try again.", 401);
  }
}
