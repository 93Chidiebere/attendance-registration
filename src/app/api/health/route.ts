import { jsonOk, jsonError } from "@/lib/api/errors";
import { getReadyDb } from "@/lib/auth/rbac";
import { pingRedis } from "@/lib/redis";
import { getInstitutionBranding } from "@/lib/env";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Redact any embedded credentials in URLs (e.g. postgresql://user:pass@host)
  return raw.replace(/:\/\/[^@\s]+@/g, "://***:***@");
}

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
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: unknown }).code)
        : undefined;
    logger.error(
      {
        errCode: code,
        errName: err instanceof Error ? err.name : typeof err,
        errMessage: sanitizeErrorMessage(err),
      },
      "Health check failed",
    );
    return jsonError("INTERNAL_ERROR", "Database health check failed", 503);
  }
}
