import { NextRequest, NextResponse } from "next/server";
import { getAuthAdapter } from "@/lib/auth/mock-sso";
import { attachSessionCookie, createSessionToken } from "@/lib/auth/session";
import { attachCsrfCookie, generateCsrfToken } from "@/lib/auth/csrf";
import { upsertUserFromIdentity } from "@/lib/auth/users";
import { writeAuditLog } from "@/lib/audit/logger";
import { getReadyDb } from "@/lib/auth/rbac";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/security/rate-limit";
import { recordRateLimitHit } from "@/lib/observability/metrics";
import { getClientIp, getPublicOrigin } from "@/lib/request";
import { jsonError } from "@/lib/api/errors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const AUTH_CALLBACK_IP_LIMIT_PER_MIN = 120;

export async function GET(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({
    key: `auth_callback:ip:${ip}`,
    limit: AUTH_CALLBACK_IP_LIMIT_PER_MIN,
  });
  if (!rl.allowed) {
    recordRateLimitHit("auth_callback");
    return rateLimitExceededResponse(
      rl,
      "Too many sign-in attempts from this network. Please wait a moment and try again.",
    );
  }

  try {
    const adapter = getAuthAdapter();
    const { identity, returnTo } = await adapter.resolveCallback(req.nextUrl.searchParams);

    const db = await getReadyDb();

    const user = await upsertUserFromIdentity(db, identity);

    if (user.status !== "active") {
      return jsonError("FORBIDDEN", "Your account is not active. Contact the Registrar.", 403);
    }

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

    const destination = new URL(returnTo, getPublicOrigin(req));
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
