import type { NextRequest, NextResponse } from "next/server";
import type { DatabaseClient } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { readSessionFromRequest } from "@/lib/auth/session";
import { verifyCsrfFromRequest } from "@/lib/auth/csrf";
import { findUserById } from "@/lib/auth/users";
import { jsonError, type ApiErrorBody } from "@/lib/api/errors";
import type { AuthenticatedUser, UserRole } from "@/lib/auth/types";

export interface AuthContext {
  user: AuthenticatedUser;
  db: DatabaseClient;
}

export type AuthGuardResult =
  | { ok: true; ctx: AuthContext }
  | { ok: false; response: NextResponse<ApiErrorBody> };

import { getEnv } from "@/lib/env";

const globalForMigrate = globalThis as unknown as {
  __attendanceMigratedDbs?: WeakSet<DatabaseClient>;
  __attendanceMigratePromises?: WeakMap<DatabaseClient, Promise<void>>;
};

export async function getReadyDb(): Promise<DatabaseClient> {
  const env = getEnv();
  const db = getDb();
  const shouldAutoMigrate = db.driver === "pglite" || env.AUTO_MIGRATE;

  if (!shouldAutoMigrate) return db;

  if (!globalForMigrate.__attendanceMigratedDbs) {
    globalForMigrate.__attendanceMigratedDbs = new WeakSet();
  }
  if (!globalForMigrate.__attendanceMigratePromises) {
    globalForMigrate.__attendanceMigratePromises = new WeakMap();
  }

  if (!globalForMigrate.__attendanceMigratedDbs.has(db)) {
    let p = globalForMigrate.__attendanceMigratePromises.get(db);
    if (!p) {
      p = runMigrations(db)
        .then(() => {
          globalForMigrate.__attendanceMigratedDbs?.add(db);
        })
        .finally(() => {
          globalForMigrate.__attendanceMigratePromises?.delete(db);
        });
      globalForMigrate.__attendanceMigratePromises.set(db, p);
    }
    await p;
  }

  return db;
}

export async function requireAuth(
  req: NextRequest,
  options?: { allowedRoles?: readonly UserRole[]; requireCsrf?: boolean },
): Promise<AuthGuardResult> {
  if (options?.requireCsrf && !verifyCsrfFromRequest(req)) {
    return {
      ok: false,
      response: jsonError("CSRF_INVALID", "Invalid or missing CSRF token.", 403),
    };
  }

  const session = readSessionFromRequest(req);
  if (!session) {
    return {
      ok: false,
      response: jsonError("UNAUTHENTICATED", "Sign in through the university portal to continue.", 401),
    };
  }

  const db = await getReadyDb();
  const user = await findUserById(db, session.sub);
  if (!user || user.status !== "active") {
    return {
      ok: false,
      response: jsonError("UNAUTHENTICATED", "Your session is no longer valid.", 401),
    };
  }

  if (options?.allowedRoles && !options.allowedRoles.includes(user.role)) {
    return {
      ok: false,
      response: jsonError(
        "FORBIDDEN",
        "You do not have permission to perform this action.",
        403,
      ),
    };
  }

  return { ok: true, ctx: { user, db } };
}

/**
 * Resolve all department IDs an HOD (or user) is scoped to.
 * Combines explicit roles_assignments (scope_type='department') and users.department_id.
 */
export async function getUserDepartmentScopes(
  db: DatabaseClient,
  userId: string,
): Promise<string[]> {
  const res = await db.query<{ dept_id: string }>(
    `SELECT scope_id AS dept_id
       FROM roles_assignments
      WHERE user_id = $1 AND scope_type = 'department' AND scope_id IS NOT NULL
     UNION
     SELECT department_id AS dept_id
       FROM users
      WHERE id = $1 AND department_id IS NOT NULL`,
    [userId],
  );
  return res.rows.map((r) => r.dept_id);
}

/**
 * Resolve all offering IDs a lecturer is assigned to (either via offering_lecturers or timetable_slots).
 */
export async function getLecturerOfferingIds(
  db: DatabaseClient,
  lecturerId: string,
): Promise<string[]> {
  const res = await db.query<{ offering_id: string }>(
    `SELECT offering_id FROM offering_lecturers WHERE lecturer_id = $1
     UNION
     SELECT offering_id FROM timetable_slots WHERE lecturer_id = $1`,
    [lecturerId],
  );
  return res.rows.map((r) => r.offering_id);
}

/**
 * Resolve offering IDs a course rep is assigned to.
 */
export async function getCourseRepOfferingIds(
  db: DatabaseClient,
  userId: string,
): Promise<string[]> {
  const res = await db.query<{ scope_id: string }>(
    `SELECT scope_id
       FROM roles_assignments
      WHERE user_id = $1 AND role = 'course_rep' AND scope_type = 'offering' AND scope_id IS NOT NULL`,
    [userId],
  );
  return res.rows.map((r) => r.scope_id);
}

/**
 * Enforce department-level access boundary (Section 4).
 */
export async function canAccessDepartment(
  db: DatabaseClient,
  user: AuthenticatedUser,
  departmentId: string,
): Promise<boolean> {
  if (user.role === "admin" || user.role === "auditor") return true;
  if (user.role === "hod") {
    const allowed = await getUserDepartmentScopes(db, user.id);
    return allowed.includes(departmentId);
  }
  return false;
}

/**
 * Enforce offering-level read access boundary (Section 4).
 * A lecturer can NEVER see or modify another lecturer's offering/sessions.
 */
export async function canReadOffering(
  db: DatabaseClient,
  user: AuthenticatedUser,
  offeringId: string,
  courseRepEnabled = false,
): Promise<boolean> {
  if (user.role === "admin" || user.role === "auditor") return true;

  if (user.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, user.id);
    if (deptIds.length === 0) return false;
    const res = await db.query<{ id: string }>(
      `SELECT co.id
         FROM course_offerings co
         JOIN courses c ON c.id = co.course_id
        WHERE co.id = $1 AND c.department_id = ANY($2::uuid[])`,
      [offeringId, deptIds],
    );
    return res.rows.length > 0;
  }

  if (user.role === "lecturer") {
    const offeringIds = await getLecturerOfferingIds(db, user.id);
    return offeringIds.includes(offeringId);
  }

  if (user.role === "course_rep" && courseRepEnabled) {
    const offeringIds = await getCourseRepOfferingIds(db, user.id);
    return offeringIds.includes(offeringId);
  }

  return false;
}
