import { jsonOk, jsonError } from "@/lib/api/errors";
import { getReadyDb } from "@/lib/auth/rbac";
import { pingRedis } from "@/lib/redis";
import { getInstitutionBranding } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await getReadyDb();
    await db.ping();
    const redisStatus = await pingRedis();
    const branding = getInstitutionBranding();

    return jsonOk({
      status: "ok",
      service: "campus-attendance-pwa",
      institution: branding.name,
      serverTimeUtc: new Date().toISOString(),
      timezone: branding.timezone,
      checks: {
        database: { status: "ok", driver: db.driver },
        redis: { status: redisStatus },
      },
    });
  } catch {
    return jsonError("INTERNAL_ERROR", "Database health check failed", 503);
  }
}
