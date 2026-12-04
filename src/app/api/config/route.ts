import { jsonOk, jsonError } from "@/lib/api/errors";
import { getDb } from "@/lib/db/client";
import { getRuntimeConfig } from "@/lib/config/service";
import { getInstitutionBranding } from "@/lib/env";
import { runMigrations } from "@/lib/db/migrate";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = getDb();
    if (db.driver === "pglite") {
      await runMigrations(db);
    }
    const runtime = await getRuntimeConfig(db);
    const branding = getInstitutionBranding();

    return jsonOk({
      branding,
      runtime,
    });
  } catch {
    return jsonError("INTERNAL_ERROR", "Failed to load configuration", 500);
  }
}
