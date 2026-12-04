import { NextRequest } from "next/server";
import { readSessionFromRequest } from "@/lib/auth/session";
import { attachCsrfCookie, CSRF_COOKIE_NAME, generateCsrfToken } from "@/lib/auth/csrf";
import { findUserById } from "@/lib/auth/users";
import { getDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { getInstitutionBranding } from "@/lib/env";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = readSessionFromRequest(req);
  if (!session) {
    return jsonError("UNAUTHENTICATED", "Sign in through the university portal to continue.", 401);
  }

  const db = getDb();
  if (db.driver === "pglite") {
    await runMigrations(db);
  }

  const user = await findUserById(db, session.sub);
  if (!user || user.status !== "active") {
    return jsonError("UNAUTHENTICATED", "Your session is no longer valid. Please sign in again.", 401);
  }

  const existingCsrf = req.cookies.get(CSRF_COOKIE_NAME)?.value;
  const csrfToken = existingCsrf ?? generateCsrfToken();

  const res = jsonOk({
    user,
    csrfToken,
    branding: getInstitutionBranding(),
    serverTimeUtc: new Date().toISOString(),
  });

  if (!existingCsrf) {
    attachCsrfCookie(res, csrfToken);
  }

  return res;
}
