import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { venueCreateSchema } from "@/lib/academics/validators";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["admin", "hod", "lecturer", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const res = await auth.ctx.db.query(
    `SELECT id, name, building, capacity, lat, lng, tolerance_m, network_cidrs, proximity_policy, created_at, updated_at
       FROM venues
      ORDER BY building ASC, name ASC`,
  );

  return jsonOk({ venues: res.rows });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = venueCreateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid venue details.", 400, {
      issues: parsed.error.issues,
    });
  }

  const v = parsed.data;
  try {
    const res = await auth.ctx.db.query<{ id: string }>(
      `INSERT INTO venues (name, building, capacity, lat, lng, tolerance_m, network_cidrs, proximity_policy)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING id, name, building, capacity, lat, lng, tolerance_m, network_cidrs, proximity_policy, created_at, updated_at`,
      [
        v.name,
        v.building,
        v.capacity,
        v.lat ?? null,
        v.lng ?? null,
        v.tolerance_m,
        v.network_cidrs,
        JSON.stringify(v.proximity_policy),
      ],
    );
    const created = res.rows[0]!;
    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "venue.create",
      entityType: "venue",
      entityId: created.id,
      after: created as unknown as Record<string, unknown>,
      ip: getClientIp(req),
    });

    return jsonOk({ venue: created }, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("unique") || msg.includes("duplicate")) {
      return jsonError("CONFLICT", "A venue with that name already exists.", 409);
    }
    return jsonError("INTERNAL_ERROR", "Failed to create venue.", 500);
  }
}
