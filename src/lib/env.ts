import { z } from "zod";

const brandingEnvSchema = z.object({
  INSTITUTION_NAME: z.string().min(1).default("Trinity University"),
  INSTITUTION_SHORT_NAME: z.string().min(1).default("Trinity Attendance"),
  INSTITUTION_MOTTO: z.string().default("Building on the Rock"),
  INSTITUTION_CAMPUS: z.string().default("Yaba, Lagos"),
  INSTITUTION_TIMEZONE: z.string().min(1).default("Africa/Lagos"),
  INSTITUTION_PRIMARY_COLOR: z.string().default("#12416C"),
  INSTITUTION_SECONDARY_COLOR: z.string().default("#0E3254"),
  INSTITUTION_ACCENT_COLOR: z.string().default("#0EA5B7"),
  INSTITUTION_ALERT_COLOR: z.string().default("#C81E2B"),
  INSTITUTION_GOLD_COLOR: z.string().default("#F3E3C3"),
  INSTITUTION_LOGO_PATH: z.string().default("/brand/trinity-logo.png"),
  INSTITUTION_CAMPUS_IMAGE_PATH: z.string().default("/brand/trinity-campus.jpg"),
  INSTITUTION_SUPPORT_EMAIL: z.string().email().default("ict-support@trinityuniversity.edu.ng"),
});

const envSchema = brandingEnvSchema.extend({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().min(1).default("pglite://.data/pglite"),
  REDIS_URL: z.string().optional().default(""),
  SESSION_SECRET: z
    .string()
    .min(32, "SESSION_SECRET must be at least 32 characters")
    .default("dev-only-session-secret-change-in-production-32chars"),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  AUTH_PROVIDER: z.enum(["mock", "oidc", "saml"]).default("mock"),
  ALLOW_MOCK_SSO_IN_PILOT: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  AUTO_MIGRATE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  BIOMETRIC_ENCRYPTION_KEY: z
    .string()
    .min(32, "BIOMETRIC_ENCRYPTION_KEY must be at least 32 characters")
    .default("dev-only-biometric-encryption-key-change-in-prod-32"),
  FACE_VERIFIER_PROVIDER: z.enum(["local", "http"]).default("local"),
  FACE_VERIFIER_URL: z.string().optional().default(""),
});

export type AppEnv = z.infer<typeof envSchema>;

export interface InstitutionBranding {
  name: string;
  shortName: string;
  motto: string;
  campus: string;
  timezone: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  alertColor: string;
  goldColor: string;
  logoPath: string;
  campusImagePath: string;
  supportEmail: string;
}

export function getEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.parse(source);

  if (parsed.NODE_ENV === "production") {
    if (parsed.SESSION_SECRET.startsWith("dev-only-") || parsed.SESSION_SECRET.startsWith("replace-with-")) {
      throw new Error("SESSION_SECRET must be set to a strong random value in production.");
    }
    if (parsed.AUTH_PROVIDER === "mock" && !parsed.ALLOW_MOCK_SSO_IN_PILOT) {
      throw new Error(
        "AUTH_PROVIDER=mock is forbidden in production unless ALLOW_MOCK_SSO_IN_PILOT=true is explicitly set for a pilot deployment.",
      );
    }
    if (parsed.DATABASE_URL.startsWith("pglite://")) {
      throw new Error("PGlite DATABASE_URL is only for development/testing; use PostgreSQL in production.");
    }
  }

  return parsed;
}

export function getInstitutionBranding(source: NodeJS.ProcessEnv = process.env): InstitutionBranding {
  const env = brandingEnvSchema.parse(source);
  return {
    name: env.INSTITUTION_NAME,
    shortName: env.INSTITUTION_SHORT_NAME,
    motto: env.INSTITUTION_MOTTO,
    campus: env.INSTITUTION_CAMPUS,
    timezone: env.INSTITUTION_TIMEZONE,
    primaryColor: env.INSTITUTION_PRIMARY_COLOR,
    secondaryColor: env.INSTITUTION_SECONDARY_COLOR,
    accentColor: env.INSTITUTION_ACCENT_COLOR,
    alertColor: env.INSTITUTION_ALERT_COLOR,
    goldColor: env.INSTITUTION_GOLD_COLOR,
    logoPath: env.INSTITUTION_LOGO_PATH,
    campusImagePath: env.INSTITUTION_CAMPUS_IMAGE_PATH,
    supportEmail: env.INSTITUTION_SUPPORT_EMAIL,
  };
}
