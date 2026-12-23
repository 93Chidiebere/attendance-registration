export interface AttendanceMetricsInput {
  heldSessions: number; // open + closed ONLY (cancelled & rescheduled excluded)
  presentCount: number;
  lateCount: number;
  lateCountsFully: boolean;
  eligibilityThresholdPct: number;
  earlyWarningThresholdPct: number;
}

export interface AttendanceMetricsResult {
  attendedCount: number;
  attendancePct: number;
  eligible: boolean;
  atRisk: boolean;
}

/**
 * Pure attendance percentage & eligibility calculator (Section 10 & 18).
 * Cancelled and rescheduled sessions MUST NOT be included in heldSessions.
 */
export function calculateAttendanceMetrics(
  input: AttendanceMetricsInput,
): AttendanceMetricsResult {
  const held = Math.max(0, input.heldSessions);
  const attendedCount = input.lateCountsFully
    ? input.presentCount + input.lateCount
    : input.presentCount;

  if (held === 0) {
    return {
      attendedCount: 0,
      attendancePct: 100,
      eligible: true,
      atRisk: false,
    };
  }

  const clampedAttended = Math.min(held, Math.max(0, attendedCount));
  const attendancePct = Math.round((clampedAttended / held) * 1000) / 10;

  return {
    attendedCount: clampedAttended,
    attendancePct,
    eligible: attendancePct >= input.eligibilityThresholdPct,
    atRisk: attendancePct < input.earlyWarningThresholdPct,
  };
}

export interface LecturerMetricsInput {
  heldSessions: number; // open + closed
  missedSessions: number;
  cancelledSessions: number;
  unauthorisedSessions: number;
  openDelaysMinutes: number[]; // (opened_at - scheduled_start) in minutes for held sessions
  punctualToleranceMin?: number; // default 10 min after scheduled start
}

export interface LecturerMetricsResult {
  expectedSessions: number; // held + missed (cancelled & rescheduled excluded)
  heldVsScheduledPct: number;
  avgOpenDelayMin: number | null;
  punctualStartPct: number | null;
}

export function calculateLecturerMetrics(
  input: LecturerMetricsInput,
): LecturerMetricsResult {
  const expectedSessions = input.heldSessions + input.missedSessions;
  const heldVsScheduledPct =
    expectedSessions === 0
      ? 100
      : Math.round((input.heldSessions / expectedSessions) * 1000) / 10;

  if (input.openDelaysMinutes.length === 0) {
    return {
      expectedSessions,
      heldVsScheduledPct,
      avgOpenDelayMin: null,
      punctualStartPct: null,
    };
  }

  const tol = input.punctualToleranceMin ?? 10;
  const avgOpenDelayMin =
    Math.round(
      (input.openDelaysMinutes.reduce((sum, d) => sum + d, 0) / input.openDelaysMinutes.length) *
        10,
    ) / 10;
  const punctualCount = input.openDelaysMinutes.filter((d) => d <= tol).length;
  const punctualStartPct =
    Math.round((punctualCount / input.openDelaysMinutes.length) * 1000) / 10;

  return {
    expectedSessions,
    heldVsScheduledPct,
    avgOpenDelayMin,
    punctualStartPct,
  };
}
