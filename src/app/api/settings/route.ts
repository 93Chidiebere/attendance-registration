import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { runtimeConfigSchema, type RuntimeConfigKey } from "@/lib/config/defaults";
import { getRuntimeConfig, setRuntimeConfigSetting } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const settingPatchSchema = z.object({
  key: z.string(),
  value: z.unknown(),
  scope: z.string().trim().min(1).max(120).default("global"),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin", "hod", "auditor"] });
  if (!auth.ok) return auth.response;

  const scope = req.nextUrl.searchParams.get("scope") ?? "global";
  const runtime = await getRuntimeConfig(auth.ctx.db, scope);
  return jsonOk({ scope, settings: runtime });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = settingPatchSchema.safeParse(body);
  if (!parsed.success || !(parsed.data.key in runtimeConfigSchema.shape)) {
    return jsonError("VALIDATION_ERROR", "Unknown or invalid configuration setting.", 400);
  }

  const key = parsed.data.key as RuntimeConfigKey;
  const scope = parsed.data.scope;
  const beforeCfg = await getRuntimeConfig(auth.ctx.db, scope);

  try {
    const updatedValue = await setRuntimeConfigSetting(auth.ctx.db, {
      key,
      value: parsed.data.value as never,
      scope,
      updatedBy: auth.ctx.user.id,
    });

    await writeAuditLog(auth.ctx.db, {
      actorId: auth.ctx.user.id,
      action: "config.update",
      entityType: "config_setting",
      entityId: `${scope}:${key}`,
      before: { [key]: beforeCfg[key] },
      after: { [key]: updatedValue },
      ip: getClientIp(req),
    });

    return jsonOk({ key, scope, value: updatedValue });
  } catch (err) {
    return jsonError(
      "VALIDATION_ERROR",
      err instanceof Error ? err.message : "Invalid configuration value.",
      400,
    );
  }
}
