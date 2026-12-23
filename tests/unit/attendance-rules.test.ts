import { describe, it, expect } from "vitest";
import { evaluateAttendanceTiming, hashDeviceId } from "@/lib/attendance/rules";
import { getEnv } from "@/lib/env";

describe("attendance timing rules (Present / Late / Scan Window Closed)", () => {
  const openedAt = new Date("2026-10-07T08:00:00Z"); // 09:00 Lagos
  const scheduledStart = new Date("2026-10-07T08:00:00Z");

  it("classifies on-time scans as present up to exact ON_TIME_WINDOW_MIN boundary", () => {
    const atStart = evaluateAttendanceTiming({
      openedAt,
      scheduledStart,
      checkedInAt: new Date("2026-10-07T08:00:00Z"),
      onTimeWindowMin: 15,
      scanWindowMin: 45,
    });
    expect(atStart).toEqual({ allowed: true, status: "present", elapsedMinutes: 0 });

    const atExact15 = evaluateAttendanceTiming({
      openedAt,
      scheduledStart,
      checkedInAt: new Date("2026-10-07T08:15:00Z"),
      onTimeWindowMin: 15,
      scanWindowMin: 45,
    });
    expect(atExact15).toEqual({ allowed: true, status: "present", elapsedMinutes: 15 });
  });

  it("classifies scans after ON_TIME_WINDOW_MIN up to SCAN_WINDOW_MIN as late", () => {
    const at15m01s = evaluateAttendanceTiming({
      openedAt,
      scheduledStart,
      checkedInAt: new Date("2026-10-07T08:15:01Z"),
      onTimeWindowMin: 15,
      scanWindowMin: 45,
    });
    expect(at15m01s.allowed).toBe(true);
    if (at15m01s.allowed) expect(at15m01s.status).toBe("late");

    const atExact45 = evaluateAttendanceTiming({
      openedAt,
      scheduledStart,
      checkedInAt: new Date("2026-10-07T08:45:00Z"),
      onTimeWindowMin: 15,
      scanWindowMin: 45,
    });
    expect(atExact45).toEqual({ allowed: true, status: "late", elapsedMinutes: 45 });
  });

  it("blocks scans after SCAN_WINDOW_MIN closes", () => {
    const after45 = evaluateAttendanceTiming({
      openedAt,
      scheduledStart,
      checkedInAt: new Date("2026-10-07T08:45:01Z"),
      onTimeWindowMin: 15,
      scanWindowMin: 45,
    });
    expect(after45.allowed).toBe(false);
  });

  it("hashes device IDs deterministically via SHA-256", () => {
    const h1 = hashDeviceId("device-uuid-1234");
    const h2 = hashDeviceId("device-uuid-1234");
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
    expect(h1).not.toContain("device-uuid-1234");
  });

  it("allows mock SSO in production ONLY when ALLOW_MOCK_SSO_IN_PILOT=true is explicitly set", () => {
    const ok = getEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://u:p@db.neon.tech/app?sslmode=require",
      SESSION_SECRET: "pilot-strong-random-secret-at-least-32-chars-0001",
      AUTH_PROVIDER: "mock",
      ALLOW_MOCK_SSO_IN_PILOT: "true",
    });
    expect(ok.ALLOW_MOCK_SSO_IN_PILOT).toBe(true);
  });
});
