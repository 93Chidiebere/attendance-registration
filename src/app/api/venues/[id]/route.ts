import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { venueUpdateSchema } from "@/lib/academics/validators";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["admin", "hod", "lecturer", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const res = await auth.ctx.db.query(
    `SELECT id, name, building, capacity, lat, lng, tolerance_m, network_cidrs, proximity_policy, created_at, updated_at
       FROM venues WHERE id = $1`,
    [id],
  );
  if (!res.rows[0]) {
    return jsonError("NOT_FOUND", "Venue not found.", 404);
  }
  return jsonOk({ venue: res.rows[0] });
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existingRes = await auth.ctx.db.query("SELECT * FROM venues WHERE id = $1", [id]);
  const before = existingRes.rows[0];
  if (!before) {
    return jsonError("NOT_FOUND", "Venue not found.", 404);
  }

  const body = await req.json().catch(() => null);
  const parsed = venueUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid venue update.", 400, {
      issues: parsed.error.issues,
    });
  }

  const u = parsed.data;
  const res = await auth.ctx.db.query(
    `UPDATE venues
        SET name = COALESCE($2, name),
            building = COALESCE($3, building),
            capacity = COALESCE($4, capacity),
            lat = CASE WHEN $5::boolean THEN $6 ELSE lat END,
            lng = CASE WHEN $7::boolean THEN $8 ELSE lng END,
            tolerance_m = COALESCE($9, tolerance_m),
            network_cidrs = COALESCE($10, network_cidrs),
            proximity_policy = COALESCE($11::jsonb, proximity_policy)
      WHERE id = $1
      RETURNING id, name, building, capacity, lat, lng, tolerance_m, network_cidrs, proximity_policy, created_at, updated_at`,
    [
      id,
      u.name ?? null,
      u.building ?? null,
      u.capacity ?? null,
      u.lat !== undefined,
      u.lat ?? null,
      u.lng !== undefined,
      u.lng ?? null,
      u.tolerance_m ?? null,
      u.network_cidrs ?? null,
      u.proximity_policy ? JSON.stringify(u.proximity_policy) : null,
    ],
  );

  const after = res.rows[0]!;
  await writeAuditLog(auth.ctx.db, {
    actorId: auth.ctx.user.id,
    action: "venue.update",
    entityType: "venue",
    entityId: id,
    before,
    after,
    ip: getClientIp(req),
  });

  return jsonOk({ venue: after });
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const existingRes = await auth.ctx.db.query("SELECT * FROM venues WHERE id = $1", [id]);
  const before = existingRes.rows[0];
  if (!before) {
    return jsonError("NOT_FOUND", "Venue not found.", 404);
  }

  try {
    await auth.ctx.db.query("DELETE FROM venues WHERE id = $1", [id]);
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "venue.delete",
      entityType: "venue",
      entityId: id,
      before,
      ip: getClientIp(req),
    });
    return jsonOk({ deleted: true });
  } catch {
    return jsonError(
      "CONFLICT",
      "Venue cannot be deleted while timetable slots or sessions reference it.",
      409,
    );
  }
}
