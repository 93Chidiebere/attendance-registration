import type { DatabaseClient } from "@/lib/db/client";
import {
  DEFAULT_RUNTIME_CONFIG,
  runtimeConfigSchema,
  validateConfigValue,
  type RuntimeConfig,
  type RuntimeConfigKey,
} from "@/lib/config/defaults";

interface ConfigRow {
  key: string;
  scope: string;
  value: unknown;
}

export async function getRuntimeConfig(
  db: DatabaseClient,
  scope = "global",
): Promise<RuntimeConfig> {
  const scopes = scope === "global" ? ["global"] : ["global", scope];
  const res = await db.query<ConfigRow>(
    `SELECT key, scope, value FROM config_settings WHERE scope = ANY($1::text[])`,
    [scopes],
  );

  const merged: Record<string, unknown> = { ...DEFAULT_RUNTIME_CONFIG };

  // Apply global first, then narrower scope overrides
  const ordered = [...res.rows].sort((a, b) => {
    if (a.scope === b.scope) return 0;
    return a.scope === "global" ? -1 : 1;
  });

  for (const row of ordered) {
    if (row.key in runtimeConfigSchema.shape) {
      merged[row.key] = row.value;
    }
  }

  return runtimeConfigSchema.parse(merged);
}

export async function setRuntimeConfigSetting<K extends RuntimeConfigKey>(
  db: DatabaseClient,
  params: {
    key: K;
    value: RuntimeConfig[K];
    scope?: string;
    updatedBy?: string | null;
  },
): Promise<RuntimeConfig[K]> {
  const validated = validateConfigValue(params.key, params.value);
  const scope = params.scope ?? "global";

  await db.query(
    `INSERT INTO config_settings (key, scope, value, updated_by)
     VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (key, scope)
     DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [params.key, scope, JSON.stringify(validated), params.updatedBy ?? null],
  );

  return validated;
}
