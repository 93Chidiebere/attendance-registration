import { NextRequest } from "next/server";
import { canReadOffering, requireAuth } from "@/lib/auth/rbac";
import { getRuntimeConfig } from "@/lib/config/service";
import { registrationCreateSchema } from "@/lib/academics/validators";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;

  const offeringId = req.nextUrl.searchParams.get("offeringId");
  const { user, db } = auth.ctx;

  if (offeringId) {
    const cfg = await getRuntimeConfig(db);
    const allowed = await canReadOffering(db, user, offeringId, cfg.COURSE_REP_ENABLED);
    if (!allowed) {
      return jsonError("FORBIDDEN", "You do not have access to this offering's registrations.", 403);
    }

    const res = await db.query(
      `SELECT r.id, r.offering_id, r.student_id, r.status, r.source, r.registration_type,
              u.matric_or_staff_no AS matric_no, u.name AS student_name, u.level AS student_level
         FROM registrations r
         JOIN users u ON u.id = r.student_id
        WHERE r.offering_id = $1
        ORDER BY u.matric_or_staff_no ASC`,
      [offeringId],
    );
    return jsonOk({ registrations: res.rows });
  }

  if (user.role === "student" || user.role === "course_rep") {
    const res = await db.query(
      `SELECT r.id, r.offering_id, r.status, r.registration_type,
              c.code AS course_code, c.title AS course_title, co.section
         FROM registrations r
         JOIN course_offerings co ON co.id = r.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE r.student_id = $1
        ORDER BY c.code ASC`,
      [user.id],
    );
    return jsonOk({ registrations: res.rows });
  }

  if (user.role === "admin" || user.role === "auditor") {
    const res = await db.query(
      `SELECT r.id, r.offering_id, r.student_id, r.status, r.registration_type,
              u.matric_or_staff_no AS matric_no, c.code AS course_code
         FROM registrations r
         JOIN users u ON u.id = r.student_id
         JOIN course_offerings co ON co.id = r.offering_id
         JOIN courses c ON c.id = co.course_id
        ORDER BY c.code ASC, u.matric_or_staff_no ASC
        LIMIT 500`,
    );
    return jsonOk({ registrations: res.rows });
  }

  return jsonError("VALIDATION_ERROR", "Specify an offeringId query parameter.", 400);
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = registrationCreateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid registration payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  const r = parsed.data;
  const res = await auth.ctx.db.query<{ id: string }>(
    `INSERT INTO registrations (offering_id, student_id, status, source, registration_type)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (offering_id, student_id)
     DO UPDATE SET status = EXCLUDED.status,
                   source = EXCLUDED.source,
                   registration_type = EXCLUDED.registration_type,
                   updated_at = NOW()
     RETURNING id, offering_id, student_id, status, source, registration_type`,
    [r.offering_id, r.student_id, r.status, r.source, r.registration_type],
  );

  const saved = res.rows[0]!;
  await writeAuditLog(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    action: "registration.upsert",
    entityType: "registration",
    entityId: saved.id,
    after: saved as unknown as Record<string, unknown>,
    ip: getClientIp(req),
  });

  return jsonOk({ registration: saved }, 201);
}
