import { NextRequest } from "next/server";
import { z } from "zod";
import { getUserDepartmentScopes, requireAuth } from "@/lib/auth/rbac";
import { DomainError, submitRescheduleRequest } from "@/lib/sessions/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const rescheduleCreateSchema = z.object({
  class_session_id: z.string().uuid(),
  new_start: z.string().datetime({ offset: true }),
  new_end: z.string().datetime({ offset: true }),
  new_venue_id: z.string().uuid(),
  reason: z.string().trim().min(5).max(500),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const { user, db } = auth.ctx;
  const statusFilter = req.nextUrl.searchParams.get("status");

  const baseSelect = `
    SELECT rr.id, rr.class_session_id, rr.slot_id, rr.offering_id,
           rr.new_start, rr.new_end, rr.new_venue_id, rr.reason, rr.status,
           rr.requested_by, rr.decided_by, rr.decided_at, rr.decision_note,
           rr.spawned_session_id, rr.created_at,
           c.code AS course_code, c.title AS course_title, c.department_id,
           d.code AS department_code,
           v.name AS new_venue_name,
           req_u.name AS requested_by_name,
           orig.scheduled_start AS original_start,
           orig.scheduled_end AS original_end
      FROM reschedule_requests rr
      JOIN course_offerings co ON co.id = rr.offering_id
      JOIN courses c ON c.id = co.course_id
      JOIN departments d ON d.id = c.department_id
      JOIN venues v ON v.id = rr.new_venue_id
      JOIN users req_u ON req_u.id = rr.requested_by
      LEFT JOIN class_sessions orig ON orig.id = rr.class_session_id`;

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (statusFilter && ["submitted", "approved", "rejected"].includes(statusFilter)) {
    params.push(statusFilter);
    clauses.push(`rr.status = $${params.length}`);
  }

  if (user.role === "lecturer") {
    params.push(user.id);
    clauses.push(`rr.requested_by = $${params.length}`);
  } else if (user.role === "hod") {
    const deptIds = await getUserDepartmentScopes(db, user.id);
    if (deptIds.length === 0) return jsonOk({ rescheduleRequests: [] });
    params.push(deptIds);
    clauses.push(`c.department_id = ANY($${params.length}::uuid[])`);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const res = await db.query(
    `${baseSelect} ${where} ORDER BY rr.created_at DESC LIMIT 100`,
    params,
  );

  return jsonOk({ rescheduleRequests: res.rows });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = rescheduleCreateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid reschedule request payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const request = await submitRescheduleRequest(auth.ctx.db, {
      classSessionId: parsed.data.class_session_id,
      newStart: new Date(parsed.data.new_start),
      newEnd: new Date(parsed.data.new_end),
      newVenueId: parsed.data.new_venue_id,
      reason: parsed.data.reason,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ rescheduleRequest: request }, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to submit reschedule request.", 500);
  }
}
