import path from "path";
import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const importRequestSchema = z.union([
  z.object({
    mode: z.literal("pilot_seed"),
  }),
  z.object({
    mode: z.literal("csv").optional(),
    studentsCsv: z.string().optional(),
    staffCsv: z.string().optional(),
    coursesCsv: z.string().optional(),
    offeringsCsv: z.string().optional(),
    registrationsCsv: z.string().optional(),
    venuesCsv: z.string().optional(),
    slotsCsv: z.string().optional(),
  }),
]);

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  try {
    const raw = await req.json();
    const parsed = importRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", "Invalid portal import payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const adapter =
      "mode" in parsed.data && parsed.data.mode === "pilot_seed"
        ? CsvPortalAdapter.fromDirectory(
            path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
          )
        : new CsvPortalAdapter(parsed.data);

    const summary = await importFromPortalAdapter(auth.ctx.db, adapter, {
      actorId: auth.ctx.user.id,
      ip: getClientIp(req),
    });

    return jsonOk({ imported: true, summary }, 200);
  } catch (err) {
    return jsonError(
      "VALIDATION_ERROR",
      err instanceof Error ? err.message : "Portal import failed.",
      400,
    );
  }
}
