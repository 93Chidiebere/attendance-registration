import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser, AuthIdentity, UserRole } from "@/lib/auth/types";

interface UserRow {
  id: string;
  matric_or_staff_no: string;
  email: string;
  name: string;
  role: UserRole;
  status: "active" | "inactive" | "suspended";
  level: number | null;
  portal_ref: string | null;
}

function mapUserRow(row: UserRow): AuthenticatedUser {
  return {
    id: row.id,
    matricOrStaffNo: row.matric_or_staff_no,
    email: row.email,
    name: row.name,
    role: row.role,
    status: row.status,
    level: row.level,
    portalRef: row.portal_ref,
  };
}

export async function upsertUserFromIdentity(
  db: DatabaseClient,
  identity: AuthIdentity,
): Promise<AuthenticatedUser> {
  const res = await db.query<UserRow>(
    `INSERT INTO users (matric_or_staff_no, email, name, role, level, portal_ref)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (matric_or_staff_no)
     DO UPDATE SET
       email = EXCLUDED.email,
       name = EXCLUDED.name,
       role = EXCLUDED.role,
       level = EXCLUDED.level,
       portal_ref = EXCLUDED.portal_ref,
       updated_at = NOW()
     RETURNING id, matric_or_staff_no, email, name, role, status, level, portal_ref`,
    [
      identity.matricOrStaffNo,
      identity.email,
      identity.name,
      identity.role,
      identity.level ?? null,
      identity.portalRef,
    ],
  );

  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to upsert user record from SSO identity");
  }
  return mapUserRow(row);
}

export async function findUserById(
  db: DatabaseClient,
  userId: string,
): Promise<AuthenticatedUser | null> {
  const res = await db.query<UserRow>(
    `SELECT id, matric_or_staff_no, email, name, role, status, level, portal_ref
     FROM users
     WHERE id = $1`,
    [userId],
  );
  const row = res.rows[0];
  return row ? mapUserRow(row) : null;
}
