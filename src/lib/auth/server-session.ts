import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth/session";
import { CSRF_COOKIE_NAME } from "@/lib/auth/csrf";
import { findUserById } from "@/lib/auth/users";
import { getReadyDb } from "@/lib/auth/rbac";
import type { AuthenticatedUser } from "@/lib/auth/types";
import type { DatabaseClient } from "@/lib/db/client";

export async function getServerSession(): Promise<{
  user: AuthenticatedUser | null;
  csrfToken: string;
  db: DatabaseClient;
}> {
  const cookieStore = await cookies();
  const rawSession = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const csrfToken = cookieStore.get(CSRF_COOKIE_NAME)?.value ?? "";
  const db = await getReadyDb();

  if (!rawSession) {
    return { user: null, csrfToken, db };
  }

  const claims = verifySessionToken(rawSession);
  if (!claims) {
    return { user: null, csrfToken, db };
  }

  const user = await findUserById(db, claims.sub);
  if (!user || user.status !== "active") {
    return { user: null, csrfToken, db };
  }

  return { user, csrfToken, db };
}
