import { describe, it, expect } from "vitest";
import {
  calculateAttendanceMetrics,
  calculateLecturerMetrics,
} from "@/lib/reports/calc";
import { buildCsvDocument, escapeCsvCell } from "@/lib/reports/csv";

describe("attendance percentage & eligibility reconciliation", () => {
  it("calculates exact percentages with LATE_COUNTS_FULLY true vs false", () => {
    // 2 present + 1 late out of 3 held = 100% when late counts fully
    const full = calculateAttendanceMetrics({
      heldSessions: 3,
      presentCount: 2,
      lateCount: 1,
      lateCountsFully: true,
      eligibilityThresholdPct: 75,
      earlyWarningThresholdPct: 80,
    });
    expect(full).toEqual({
      attendedCount: 3,
      attendancePct: 100,
      eligible: true,
      atRisk: false,
    });

    // When LATE_COUNTS_FULLY=false: 2/3 = 66.7% -> ineligible & at risk
    const strict = calculateAttendanceMetrics({
      heldSessions: 3,
      presentCount: 2,
      lateCount: 1,
      lateCountsFully: false,
      eligibilityThresholdPct: 75,
      earlyWarningThresholdPct: 80,
    });
    expect(strict).toEqual({
      attendedCount: 2,
      attendancePct: 66.7,
      eligible: false,
      atRisk: true,
    });

    // Exact 75% boundary: eligible (>= 75), still atRisk (< 80)
    const boundary = calculateAttendanceMetrics({
      heldSessions: 4,
      presentCount: 3,
      lateCount: 0,
      lateCountsFully: true,
      eligibilityThresholdPct: 75,
      earlyWarningThresholdPct: 80,
    });
    expect(boundary).toEqual({
      attendedCount: 3,
      attendancePct: 75,
      eligible: true,
      atRisk: true,
    });

    // Zero held sessions (e.g. all cancelled or semester start) -> 100%, eligible, not at risk
    const zero = calculateAttendanceMetrics({
      heldSessions: 0,
      presentCount: 0,
      lateCount: 0,
      lateCountsFully: true,
      eligibilityThresholdPct: 75,
      earlyWarningThresholdPct: 80,
    });
    expect(zero.eligible).toBe(true);
    expect(zero.atRisk).toBe(false);
  });

  it("computes lecturer held-vs-scheduled and punctuality excluding cancelled sessions", () => {
    const res = calculateLecturerMetrics({
      heldSessions: 3,
      missedSessions: 1,
      cancelledSessions: 2, // excluded from expectedSessions denominator
      unauthorisedSessions: 1,
      openDelaysMinutes: [4, 18, 2], // avg = 8.0 min; 2/3 punctual (<= 10m) = 66.7%
    });
    expect(res).toEqual({
      expectedSessions: 4,
      heldVsScheduledPct: 75,
      avgOpenDelayMin: 8,
      punctualStartPct: 66.7,
    });
  });
});

describe("CSV serialization & formula-injection protection", () => {
  it("escapes commas/quotes and neutralizes spreadsheet formula prefixes", () => {
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(escapeCsvCell("@evil")).toBe("'@evil");
    // Pure negative numbers must remain numeric
    expect(escapeCsvCell(-4.5)).toBe("-4.5");

    const doc = buildCsvDocument(
      ["Matric", "Name", "Pct"],
      [["TU/2023/CSC/0042", 'Okafor, "Adaeze"', 87.5]],
    );
    expect(doc).toBe('Matric,Name,Pct\r\nTU/2023/CSC/0042,"Okafor, ""Adaeze""",87.5\r\n');
  });
});
