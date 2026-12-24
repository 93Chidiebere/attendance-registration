import fs from "fs";
import path from "path";
import type { DatabaseClient } from "@/lib/db/client";
import { getEnv, getInstitutionBranding } from "@/lib/env";
import { pingRedis } from "@/lib/redis";
import { getRuntimeConfig } from "@/lib/config/service";

export type ReadinessCheckStatus = "pass" | "warn" | "fail";

export interface ReadinessCheckItem {
  id: string;
  label: string;
  status: ReadinessCheckStatus;
  detail: string;
}

export interface PilotReadinessReport {
  overallStatus: "ready" | "ready_with_warnings" | "not_ready";
  generatedAt: string;
  institution: {
    name: string;
    campus: string;
    timezone: string;
    appUrl: string;
  };
  summary: {
    passed: number;
    warnings: number;
    failed: number;
  };
  checks: ReadinessCheckItem[];
  activePolicy: {
    eligibilityThresholdPct: number;
    earlyWarningThresholdPct: number;
    tokenTtlSeconds: number;
    scanWindowMin: number;
    faceVerificationEnabled: boolean;
    proximityEnforcementEnabled: boolean;
    allowUnregisteredAttendance: boolean;
    attemptRateLimitPerDevice: number;
    retentionFaceCaptureDays: number;
  };
}

function listExpectedMigrationFiles(): string[] {
  const migrationsDir = path.resolve(process.cwd(), "migrations");
  if (!fs.existsSync(migrationsDir)) return [];
  return fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Phase 10: Pre-flight pilot readiness evaluator (Section 18 & 19).
 * Inspects database migrations, audit immutability trigger, Redis connectivity,
 * security secret strength, SSO mode, pilot dataset completeness, and active policy.
 */
export async function evaluatePilotReadiness(
  db: DatabaseClient,
): Promise<PilotReadinessReport> {
  const env = getEnv();
  const branding = getInstitutionBranding();
  const checks: ReadinessCheckItem[] = [];

  const [migRes, triggerRes, countsRes, redisStatus, cfg] = await Promise.all([
    db
      .query<{ filename: string }>("SELECT filename FROM schema_migrations ORDER BY filename ASC")
      .catch(() => ({ rows: [] as Array<{ filename: string }>, rowCount: 0 })),
    db
      .query<{ tgname: string }>(
        `SELECT tgname
           FROM pg_trigger
          WHERE tgrelid = 'audit_log'::regclass
            AND NOT tgisinternal`,
      )
      .catch(() => ({ rows: [] as Array<{ tgname: string }>, rowCount: 0 })),
    db.query<{
      students: number;
      lecturers: number;
      courses: number;
      offerings: number;
      registrations: number;
      venues: number;
      slots: number;
      sessions: number;
    }>(`
      SELECT
        (SELECT COUNT(*)::int FROM users WHERE role = 'student') AS students,
        (SELECT COUNT(*)::int FROM users WHERE role IN ('lecturer', 'hod')) AS lecturers,
        (SELECT COUNT(*)::int FROM courses) AS courses,
        (SELECT COUNT(*)::int FROM course_offerings) AS offerings,
        (SELECT COUNT(*)::int FROM registrations WHERE status = 'registered') AS registrations,
        (SELECT COUNT(*)::int FROM venues) AS venues,
        (SELECT COUNT(*)::int FROM timetable_slots) AS slots,
        (SELECT COUNT(*)::int FROM class_sessions) AS sessions
    `),
    pingRedis(),
    getRuntimeConfig(db),
  ]);

  // 1. Database & migrations check
  const expectedMigrations = listExpectedMigrationFiles();
  const appliedSet = new Set(migRes.rows.map((r) => r.filename));
  const missingMigrations = expectedMigrations.filter((f) => !appliedSet.has(f));

  checks.push({
    id: "database_migrations",
    label: "PostgreSQL Schema Migrations",
    status: missingMigrations.length === 0 && expectedMigrations.length > 0 ? "pass" : "fail",
    detail:
      missingMigrations.length === 0
        ? `All ${appliedSet.size} migrations applied (${db.driver} driver).`
        : `Missing migrations: ${missingMigrations.join(", ")}.`,
  });

  // 2. Audit log immutability triggers (BEFORE UPDATE + BEFORE DELETE)
  const triggerNames = new Set(triggerRes.rows.map((r) => r.tgname.toLowerCase()));
  const hasImmutableTrigger =
    triggerNames.has("trg_audit_log_no_update") && triggerNames.has("trg_audit_log_no_delete");
  checks.push({
    id: "audit_immutability_trigger",
    label: "Append-Only Audit Log Triggers",
    status: hasImmutableTrigger ? "pass" : "fail",
    detail: hasImmutableTrigger
      ? "PostgreSQL BEFORE UPDATE and BEFORE DELETE immutability triggers are active on audit_log."
      : "Immutability trigger(s) missing on audit_log table.",
  });

  // 3. Redis availability
  checks.push({
    id: "redis_cache",
    label: "Redis Rate-Limit Store",
    status: redisStatus === "ok" ? "pass" : redisStatus === "disabled" ? "warn" : "fail",
    detail:
      redisStatus === "ok"
        ? "Redis connected and responding to PING."
        : redisStatus === "disabled"
          ? "REDIS_URL not configured — using single-instance in-memory rate-limit fallback."
          : "REDIS_URL configured but Redis PING failed (falling back to in-memory limiter).",
  });

  // 4. Security secrets strength (never leaks secret values)
  const sessionSecretIsDefault =
    env.SESSION_SECRET.startsWith("dev-only-") || env.SESSION_SECRET.startsWith("replace-with-");
  const biometricKeyIsDefault =
    env.BIOMETRIC_ENCRYPTION_KEY.startsWith("dev-only-") ||
    env.BIOMETRIC_ENCRYPTION_KEY.startsWith("replace-with-");
  checks.push({
    id: "security_secrets",
    label: "Cryptographic Secrets (Session & Biometric AES-256-GCM)",
    status:
      !sessionSecretIsDefault && !biometricKeyIsDefault
        ? "pass"
        : env.NODE_ENV === "production"
          ? "fail"
          : "warn",
    detail:
      !sessionSecretIsDefault && !biometricKeyIsDefault
        ? "Custom 32+ char SESSION_SECRET and BIOMETRIC_ENCRYPTION_KEY configured."
        : "Using development default secret(s) — set random 64-char hex keys before pilot launch.",
  });

  // 5. Auth adapter / SSO mode
  checks.push({
    id: "auth_mode",
    label: "University SSO Authentication Provider",
    status: env.AUTH_PROVIDER === "mock" ? "warn" : "pass",
    detail:
      env.AUTH_PROVIDER === "mock"
        ? "Running Mock SSO pilot adapter. Replace with University OIDC/SAML before full campus cutover."
        : `Authenticated via ${env.AUTH_PROVIDER.toUpperCase()} provider.`,
  });

  // 6. Pilot dataset completeness
  const c = countsRes.rows[0]!;
  const datasetPopulated =
    c.students > 0 &&
    c.lecturers > 0 &&
    c.courses > 0 &&
    c.offerings > 0 &&
    c.registrations > 0 &&
    c.venues > 0 &&
    c.slots > 0;
  checks.push({
    id: "pilot_dataset_seeded",
    label: "Academic Roster, Venues & Timetable Imported",
    status: datasetPopulated ? "pass" : "warn",
    detail: datasetPopulated
      ? `${c.students} students, ${c.lecturers} lecturers/HODs, ${c.courses} courses, ${c.registrations} registrations, ${c.venues} venues, ${c.slots} timetable slots.`
      : `Incomplete import (${c.students} students, ${c.courses} courses, ${c.venues} venues, ${c.slots} slots). Import dataset on /admin.`,
  });

  // 7. Class sessions generated
  checks.push({
    id: "sessions_generated",
    label: "Class Sessions Generated",
    status: c.sessions > 0 ? "pass" : "warn",
    detail:
      c.sessions > 0
        ? `${c.sessions} class session(s) generated and ready for lecturers.`
        : "No class sessions generated yet. Use /admin to generate sessions for the active week.",
  });

  // 8. HTTPS & Cookie Security
  const isHttpsAppUrl = env.APP_URL.startsWith("https://");
  checks.push({
    id: "https_and_cookies",
    label: "HTTPS Origin & Secure Session Cookies",
    status:
      isHttpsAppUrl && env.COOKIE_SECURE
        ? "pass"
        : env.NODE_ENV === "production"
          ? "warn"
          : "warn",
    detail:
      isHttpsAppUrl && env.COOKIE_SECURE
        ? `Public HTTPS origin (${env.APP_URL}) with Secure httpOnly cookies enabled.`
        : `APP_URL=${env.APP_URL}, COOKIE_SECURE=${String(env.COOKIE_SECURE)} — ensure HTTPS + COOKIE_SECURE=true for mobile camera/PWA.`,
  });

  const passed = checks.filter((i) => i.status === "pass").length;
  const warnings = checks.filter((i) => i.status === "warn").length;
  const failed = checks.filter((i) => i.status === "fail").length;

  const overallStatus: PilotReadinessReport["overallStatus"] =
    failed > 0 ? "not_ready" : warnings > 0 ? "ready_with_warnings" : "ready";

  return {
    overallStatus,
    generatedAt: new Date().toISOString(),
    institution: {
      name: branding.name,
      campus: branding.campus,
      timezone: branding.timezone,
      appUrl: env.APP_URL,
    },
    summary: { passed, warnings, failed },
    checks,
    activePolicy: {
      eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
      earlyWarningThresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
      tokenTtlSeconds: cfg.TOKEN_TTL_SECONDS,
      scanWindowMin: cfg.SCAN_WINDOW_MIN,
      faceVerificationEnabled: cfg.FACE_VERIFICATION_ENABLED,
      proximityEnforcementEnabled: cfg.PROXIMITY_ENFORCEMENT_ENABLED,
      allowUnregisteredAttendance: cfg.ALLOW_UNREGISTERED_ATTENDANCE,
      attemptRateLimitPerDevice: cfg.ATTEMPT_RATE_LIMIT_PER_DEVICE,
      retentionFaceCaptureDays: cfg.RETENTION_FACE_CAPTURE_DAYS,
    },
  };
}
