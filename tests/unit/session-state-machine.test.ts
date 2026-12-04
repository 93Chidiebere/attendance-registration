import { describe, it, expect } from "vitest";
import {
  canTransitionReschedule,
  canTransitionSession,
  evaluateOpenWindow,
  findRestrictedWindowViolation,
  institutionLocalToUtc,
  toInstitutionWallClock,
} from "@/lib/sessions/state-machine";
import { DEFAULT_RUNTIME_CONFIG } from "@/lib/config/defaults";

describe("class_sessions & reschedule state machines (Section 12)", () => {
  it("allows only valid class session transitions", () => {
    expect(canTransitionSession("scheduled", "open")).toBe(true);
    expect(canTransitionSession("scheduled", "missed")).toBe(true);
    expect(canTransitionSession("scheduled", "cancelled")).toBe(true);
    expect(canTransitionSession("scheduled", "rescheduled")).toBe(true);
    expect(canTransitionSession("open", "closed")).toBe(true);

    // Invalid transitions
    expect(canTransitionSession("scheduled", "closed")).toBe(false);
    expect(canTransitionSession("open", "cancelled")).toBe(false);
    expect(canTransitionSession("open", "missed")).toBe(false);
    expect(canTransitionSession("closed", "open")).toBe(false);
    expect(canTransitionSession("missed", "open")).toBe(false);
    expect(canTransitionSession("cancelled", "open")).toBe(false);
    expect(canTransitionSession("rescheduled", "open")).toBe(false);
  });

  it("allows only submitted -> approved | rejected on reschedule requests", () => {
    expect(canTransitionReschedule("submitted", "approved")).toBe(true);
    expect(canTransitionReschedule("submitted", "rejected")).toBe(true);
    expect(canTransitionReschedule("approved", "rejected")).toBe(false);
    expect(canTransitionReschedule("rejected", "approved")).toBe(false);
  });
});

describe("open window & restricted teaching windows (Africa/Lagos)", () => {
  it("evaluates open window boundaries accurately", () => {
    const start = new Date("2026-10-05T09:00:00Z"); // 10:00 Lagos

    expect(
      evaluateOpenWindow({
        scheduledStart: start,
        now: new Date("2026-10-05T08:44:59Z"),
        openWindowBeforeMin: 15,
        openWindowAfterMin: 30,
      }).status,
    ).toBe("too_early");

    expect(
      evaluateOpenWindow({
        scheduledStart: start,
        now: new Date("2026-10-05T08:45:00Z"),
        openWindowBeforeMin: 15,
        openWindowAfterMin: 30,
      }).withinWindow,
    ).toBe(true);

    expect(
      evaluateOpenWindow({
        scheduledStart: start,
        now: new Date("2026-10-05T09:30:00Z"),
        openWindowBeforeMin: 15,
        openWindowAfterMin: 30,
      }).withinWindow,
    ).toBe(true);

    expect(
      evaluateOpenWindow({
        scheduledStart: start,
        now: new Date("2026-10-05T09:30:01Z"),
        openWindowBeforeMin: 15,
        openWindowAfterMin: 30,
      }).status,
    ).toBe("too_late");
  });

  it("converts Africa/Lagos wall clock to UTC accurately (UTC+1)", () => {
    const utc = institutionLocalToUtc("2026-10-05", "10:00", "Africa/Lagos");
    expect(utc.toISOString()).toBe("2026-10-05T09:00:00.000Z");

    const wall = toInstitutionWallClock(utc, "Africa/Lagos");
    expect(wall.dateStr).toBe("2026-10-05");
    expect(wall.weekday).toBe(1); // Monday
    expect(wall.minutesOfDay).toBe(600); // 10:00
  });

  it("blocks evenings and Wednesday sports window while permitting regular daytime slots", () => {
    const windows = DEFAULT_RUNTIME_CONFIG.RESTRICTED_TEACHING_WINDOWS;

    // Allowed: Tuesday 10:00-12:00 Lagos
    const tueMorning = findRestrictedWindowViolation({
      startUtc: institutionLocalToUtc("2026-10-06", "10:00"),
      endUtc: institutionLocalToUtc("2026-10-06", "12:00"),
      restrictedWindows: windows,
    });
    expect(tueMorning).toBeNull();

    // Blocked: Tuesday evening 18:30-20:00 Lagos
    const tueEvening = findRestrictedWindowViolation({
      startUtc: institutionLocalToUtc("2026-10-06", "18:30"),
      endUtc: institutionLocalToUtc("2026-10-06", "20:00"),
      restrictedWindows: windows,
    });
    expect(tueEvening?.label).toBe("Evening hours");

    // Blocked: Wednesday sports time 15:30-17:00 Lagos (2026-10-07 is Wednesday)
    const wedSports = findRestrictedWindowViolation({
      startUtc: institutionLocalToUtc("2026-10-07", "15:30"),
      endUtc: institutionLocalToUtc("2026-10-07", "17:00"),
      restrictedWindows: windows,
    });
    expect(wedSports?.label).toBe("Wednesday sports window");
  });
});
