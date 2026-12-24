import { z } from "zod";

export const restrictedWindowSchema = z.object({
  label: z.string().min(1),
  weekdays: z.array(z.number().int().min(0).max(6)), // 0=Sun..6=Sat
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
});

export type RestrictedTeachingWindow = z.infer<typeof restrictedWindowSchema>;

/**
 * Section 13: Admin-tunable runtime configuration with defaults.
 * Every tunable threshold lives here and can be overridden via config_settings in PostgreSQL.
 */
export const runtimeConfigSchema = z.object({
  TOKEN_TTL_SECONDS: z.number().int().min(3).max(120).default(15),
  ATTEMPT_TICKET_TTL_SECONDS: z.number().int().min(30).max(600).default(120),
  OPEN_WINDOW_BEFORE_MIN: z.number().int().min(0).max(120).default(15),
  OPEN_WINDOW_AFTER_MIN: z.number().int().min(5).max(180).default(30),
  ON_TIME_WINDOW_MIN: z.number().int().min(1).max(120).default(15),
  SCAN_WINDOW_MIN: z.number().int().min(5).max(240).default(45),
  AUTO_CLOSE_GRACE_MIN: z.number().int().min(0).max(120).default(10),
  DEVICE_MAX_STUDENTS_PER_SESSION: z.number().int().min(1).max(50).default(1),
  ALLOW_UNREGISTERED_ATTENDANCE: z.boolean().default(true),
  PROXIMITY_ENFORCEMENT_ENABLED: z.boolean().default(false),
  GPS_TOLERANCE_M: z.number().min(10).max(2000).default(50),
  GPS_MAX_ACCEPTED_ACCURACY_M: z.number().min(10).max(2000).default(100),
  CAMPUS_MAX_DISTANCE_M: z.number().min(100).max(10000).default(500),
  FACE_VERIFICATION_ENABLED: z.boolean().default(true),
  FACE_MATCH_THRESHOLD: z.number().min(0.1).max(0.99).default(0.65),
  PORTAL_PHOTO_MATCH_THRESHOLD: z.number().min(0.1).max(0.99).default(0.6),
  LIVENESS_MAX_RETRIES: z.number().int().min(1).max(10).default(3),
  OVERRIDE_CAP_PER_STUDENT_SEMESTER: z.number().int().min(0).max(50).default(3),
  ELIGIBILITY_THRESHOLD_PCT: z.number().min(0).max(100).default(75),
  EARLY_WARNING_THRESHOLD_PCT: z.number().min(0).max(100).default(80),
  EARLY_WARNING_MIN_HELD_SESSIONS: z.number().int().min(1).max(20).default(2),
  LATE_COUNTS_FULLY: z.boolean().default(true),
  COURSE_REP_ENABLED: z.boolean().default(false),
  RESTRICTED_TEACHING_WINDOWS: z
    .array(restrictedWindowSchema)
    .default([
      {
        label: "Evening hours",
        weekdays: [1, 2, 3, 4, 5],
        start: "18:00",
        end: "23:59",
      },
      {
        label: "Wednesday sports window",
        weekdays: [3],
        start: "15:00",
        end: "18:00",
      },
    ]),
  EXIT_CHECK_POLICY: z.enum(["none", "exit_scan", "random_check"]).default("none"),
  ATTEMPT_RATE_LIMIT_PER_DEVICE: z.number().int().min(1).max(120).default(10),
  RETENTION_FACE_CAPTURE_DAYS: z.number().int().min(1).max(365).default(30),
});

export type RuntimeConfig = z.infer<typeof runtimeConfigSchema>;
export type RuntimeConfigKey = keyof RuntimeConfig;

export const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = runtimeConfigSchema.parse({});

export function validateConfigValue<K extends RuntimeConfigKey>(
  key: K,
  value: unknown,
): RuntimeConfig[K] {
  const fieldSchema = runtimeConfigSchema.shape[key];
  return fieldSchema.parse(value) as RuntimeConfig[K];
}
