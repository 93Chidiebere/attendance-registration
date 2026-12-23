import crypto from "crypto";

export type AttendanceStatus = "present" | "late" | "left_early" | "pending_review" | "rejected";

export type ScanTimingOutcome =
  | { allowed: true; status: "present" | "late"; elapsedMinutes: number }
  | { allowed: false; reason: string; elapsedMinutes: number };

/**
 * Compute authoritative Present vs Late vs Scan-Window-Closed from the server clock (Section 6.2 & 13).
 * Uses actual session `openedAt` (falling back to `scheduledStart`) so students receive the full
 * on-time window when a lecturer opens slightly after the scheduled start.
 */
export function evaluateAttendanceTiming(params: {
  openedAt: Date | null;
  scheduledStart: Date;
  checkedInAt: Date;
  onTimeWindowMin: number;
  scanWindowMin: number;
}): ScanTimingOutcome {
  const baseline = params.openedAt ?? params.scheduledStart;
  const elapsedMs = Math.max(0, params.checkedInAt.getTime() - baseline.getTime());
  const elapsedMinutes = Math.floor(elapsedMs / 60_000);

  if (elapsedMs <= params.onTimeWindowMin * 60_000) {
    return { allowed: true, status: "present", elapsedMinutes };
  }

  if (elapsedMs <= params.scanWindowMin * 60_000) {
    return { allowed: true, status: "late", elapsedMinutes };
  }

  return {
    allowed: false,
    reason: `The attendance scan window (${params.scanWindowMin} minutes from session open) has closed.`,
    elapsedMinutes,
  };
}

/**
 * One-way SHA-256 hash of a client device identifier so raw browser tokens/PII are not stored.
 */
export function hashDeviceId(rawDeviceId: string): string {
  return crypto.createHash("sha256").update(rawDeviceId.trim()).digest("hex");
}
