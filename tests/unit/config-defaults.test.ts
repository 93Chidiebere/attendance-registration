import { describe, it, expect } from "vitest";
import { DEFAULT_RUNTIME_CONFIG, validateConfigValue } from "@/lib/config/defaults";
import { getEnv, getInstitutionBranding } from "@/lib/env";

describe("Section 13 runtime configuration defaults", () => {
  it("provides all required defaults without hard-coded secrets", () => {
    expect(DEFAULT_RUNTIME_CONFIG.TOKEN_TTL_SECONDS).toBe(15);
    expect(DEFAULT_RUNTIME_CONFIG.ATTEMPT_TICKET_TTL_SECONDS).toBe(120);
    expect(DEFAULT_RUNTIME_CONFIG.OPEN_WINDOW_BEFORE_MIN).toBe(15);
    expect(DEFAULT_RUNTIME_CONFIG.OPEN_WINDOW_AFTER_MIN).toBe(30);
    expect(DEFAULT_RUNTIME_CONFIG.ON_TIME_WINDOW_MIN).toBe(15);
    expect(DEFAULT_RUNTIME_CONFIG.ELIGIBILITY_THRESHOLD_PCT).toBe(75);
    expect(DEFAULT_RUNTIME_CONFIG.OVERRIDE_CAP_PER_STUDENT_SEMESTER).toBe(3);
    expect(DEFAULT_RUNTIME_CONFIG.RETENTION_FACE_CAPTURE_DAYS).toBe(30);
    expect(DEFAULT_RUNTIME_CONFIG.EXIT_CHECK_POLICY).toBe("none");
  });

  it("validates tunable values and rejects out-of-range settings", () => {
    expect(validateConfigValue("ELIGIBILITY_THRESHOLD_PCT", 80)).toBe(80);
    expect(() => validateConfigValue("ELIGIBILITY_THRESHOLD_PCT", 150)).toThrow();
    expect(() => validateConfigValue("EXIT_CHECK_POLICY", "invalid_policy")).toThrow();
  });
});

describe("environment guardrails & institution branding", () => {
  it("loads Trinity University branding from configuration", () => {
    const brand = getInstitutionBranding({
      NODE_ENV: "test",
      INSTITUTION_NAME: "Trinity University",
      INSTITUTION_TIMEZONE: "Africa/Lagos",
    });
    expect(brand.name).toBe("Trinity University");
    expect(brand.timezone).toBe("Africa/Lagos");
    expect(brand.motto).toBe("Building on the Rock");
  });

  it("blocks insecure mock auth or default secrets in production", () => {
    expect(() =>
      getEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@db:5432/app",
        SESSION_SECRET: "dev-only-session-secret-change-in-production-32chars",
        AUTH_PROVIDER: "oidc",
      }),
    ).toThrow(/SESSION_SECRET/);

    expect(() =>
      getEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@db:5432/app",
        SESSION_SECRET: "prod-strong-random-secret-key-at-least-32-chars-999",
        AUTH_PROVIDER: "mock",
      }),
    ).toThrow(/AUTH_PROVIDER=mock/);
  });
});
