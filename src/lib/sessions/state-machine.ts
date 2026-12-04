import type { RestrictedTeachingWindow } from "@/lib/config/defaults";

export const CLASS_SESSION_STATES = [
  "scheduled",
  "open",
  "closed",
  "missed",
  "cancelled",
  "rescheduled",
] as const;

export type ClassSessionState = (typeof CLASS_SESSION_STATES)[number];

export const RESCHEDULE_STATUSES = ["submitted", "approved", "rejected"] as const;
export type RescheduleStatus = (typeof RESCHEDULE_STATUSES)[number];

export const CANCELLATION_REASON_CODES = [
  "lecturer_illness",
  "public_holiday",
  "strike",
  "exam_period",
  "institutional_directive",
  "other",
] as const;
export type CancellationReasonCode = (typeof CANCELLATION_REASON_CODES)[number];

/**
 * Specification Section 12: Strict Class Session State Machine.
 */
const ALLOWED_SESSION_TRANSITIONS: Record<ClassSessionState, readonly ClassSessionState[]> = {
  scheduled: ["open", "missed", "cancelled", "rescheduled"],
  open: ["closed"],
  closed: [],
  missed: [],
  cancelled: [],
  rescheduled: [],
};

export function canTransitionSession(
  from: ClassSessionState,
  to: ClassSessionState,
): boolean {
  return ALLOWED_SESSION_TRANSITIONS[from].includes(to);
}

const ALLOWED_RESCHEDULE_TRANSITIONS: Record<RescheduleStatus, readonly RescheduleStatus[]> = {
  submitted: ["approved", "rejected"],
  approved: [],
  rejected: [],
};

export function canTransitionReschedule(
  from: RescheduleStatus,
  to: RescheduleStatus,
): boolean {
  return ALLOWED_RESCHEDULE_TRANSITIONS[from].includes(to);
}

/**
 * Evaluate whether `now` falls within the allowed lecturer open window
 * [scheduledStart - beforeMin, scheduledStart + afterMin].
 */
export function evaluateOpenWindow(params: {
  scheduledStart: Date;
  now: Date;
  openWindowBeforeMin: number;
  openWindowAfterMin: number;
}): {
  withinWindow: boolean;
  status: "within" | "too_early" | "too_late";
  windowOpensAt: Date;
  windowClosesAt: Date;
} {
  const startMs = params.scheduledStart.getTime();
  const nowMs = params.now.getTime();
  const opensMs = startMs - params.openWindowBeforeMin * 60_000;
  const closesMs = startMs + params.openWindowAfterMin * 60_000;

  if (nowMs < opensMs) {
    return {
      withinWindow: false,
      status: "too_early",
      windowOpensAt: new Date(opensMs),
      windowClosesAt: new Date(closesMs),
    };
  }
  if (nowMs > closesMs) {
    return {
      withinWindow: false,
      status: "too_late",
      windowOpensAt: new Date(opensMs),
      windowClosesAt: new Date(closesMs),
    };
  }
  return {
    withinWindow: true,
    status: "within",
    windowOpensAt: new Date(opensMs),
    windowClosesAt: new Date(closesMs),
  };
}

function parseMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(":");
  return Number(hStr) * 60 + Number(mStr);
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface LocalWallClock {
  dateStr: string; // YYYY-MM-DD in institution timezone
  weekday: number; // 0=Sun..6=Sat
  minutesOfDay: number; // 0..1439
}

/**
 * Convert a UTC Date to local wall-clock parts in the institution timezone (default Africa/Lagos).
 */
export function toInstitutionWallClock(
  utcDate: Date,
  timezone = "Africa/Lagos",
): LocalWallClock {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(utcDate);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const weekdayStr = get("weekday");
  let hour = Number(get("hour"));
  if (hour === 24) hour = 0;
  const minute = Number(get("minute"));

  return {
    dateStr: `${year}-${month}-${day}`,
    weekday: WEEKDAY_MAP[weekdayStr] ?? 0,
    minutesOfDay: hour * 60 + minute,
  };
}

/**
 * Convert a local date (YYYY-MM-DD) + local time (HH:MM[:SS]) in Africa/Lagos (UTC+01:00, no DST)
 * or configured timezone into an exact UTC Date.
 */
export function institutionLocalToUtc(
  dateStr: string,
  timeStr: string,
  timezone = "Africa/Lagos",
): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm, ss = 0] = timeStr.split(":").map(Number);

  // Start with UTC guess matching the wall clock, then adjust by the timezone offset at that instant.
  const utcGuess = new Date(Date.UTC(y!, m! - 1, d!, hh!, mm!, ss));
  const wall = toInstitutionWallClock(utcGuess, timezone);
  const [wy, wm, wd] = wall.dateStr.split("-").map(Number);
  const wallAsUtcMs = Date.UTC(
    wy!,
    wm! - 1,
    wd!,
    Math.floor(wall.minutesOfDay / 60),
    wall.minutesOfDay % 60,
    ss,
  );
  const offsetMs = wallAsUtcMs - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
}

/**
 * Check whether a proposed interval [startUtc, endUtc] violates any configured
 * RESTRICTED_TEACHING_WINDOWS (e.g. evenings or Wednesday sports time) in the institution timezone.
 */
export function findRestrictedWindowViolation(params: {
  startUtc: Date;
  endUtc: Date;
  restrictedWindows: readonly RestrictedTeachingWindow[];
  timezone?: string;
}): RestrictedTeachingWindow | null {
  const tz = params.timezone ?? "Africa/Lagos";
  const startWall = toInstitutionWallClock(params.startUtc, tz);
  const endWall = toInstitutionWallClock(params.endUtc, tz);

  // Disallow multi-day overnight classes spanning midnight
  if (startWall.dateStr !== endWall.dateStr) {
    return {
      label: "Overnight / multi-day teaching window",
      weekdays: [startWall.weekday],
      start: "00:00",
      end: "23:59",
    };
  }

  for (const win of params.restrictedWindows) {
    if (!win.weekdays.includes(startWall.weekday)) continue;
    const winStart = parseMinutes(win.start);
    const winEnd = parseMinutes(win.end);

    // Intervals [startMin, endMin) and [winStart, winEnd) overlap iff startMin < winEnd && endMin > winStart
    if (startWall.minutesOfDay < winEnd && endWall.minutesOfDay > winStart) {
      return win;
    }
  }

  return null;
}
