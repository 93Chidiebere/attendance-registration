"use client";

import { useState } from "react";
import type {
  EligibilityReportRow,
  LecturerAccountabilityRow,
} from "@/lib/reports/service";
import type { OperationalMetricsSnapshot } from "@/lib/observability/metrics";

interface AuditEntryItem {
  id: string;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  ip: string | null;
  at: string;
}

interface ReportsDashboardProps {
  csrfToken: string;
  timezone: string;
  canRunEarlyWarning: boolean;
  canViewAuditLog: boolean;
  eligibilityThresholdPct: number;
  earlyWarningThresholdPct: number;
  eligibilityRows: EligibilityReportRow[];
  accountabilityRows: LecturerAccountabilityRow[];
  auditEntries: AuditEntryItem[];
  initialMetrics?: OperationalMetricsSnapshot | null;
}

export function ReportsDashboard({
  csrfToken,
  timezone,
  canRunEarlyWarning,
  canViewAuditLog,
  eligibilityThresholdPct,
  earlyWarningThresholdPct,
  eligibilityRows,
  accountabilityRows,
  auditEntries,
  initialMetrics = null,
}: ReportsDashboardProps) {
  const [filterText, setFilterText] = useState("");
  const [onlyAtRisk, setOnlyAtRisk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<OperationalMetricsSnapshot | null>(initialMetrics);
  const [refreshingMetrics, setRefreshingMetrics] = useState(false);

  async function refreshMetrics() {
    setRefreshingMetrics(true);
    try {
      const res = await fetch("/api/admin/metrics", { credentials: "same-origin" });
      if (res.ok) {
        setMetrics((await res.json()) as OperationalMetricsSnapshot);
      }
    } finally {
      setRefreshingMetrics(false);
    }
  }

  const filteredEligibility = eligibilityRows.filter((row) => {
    if (onlyAtRisk && !row.atRisk) return false;
    if (!filterText.trim()) return true;
    const q = filterText.trim().toLowerCase();
    return (
      row.matricNo.toLowerCase().includes(q) ||
      row.studentName.toLowerCase().includes(q) ||
      row.courseCode.toLowerCase().includes(q)
    );
  });

  const totalHeld = accountabilityRows.reduce((s, r) => s + r.heldSessions, 0);
  const totalMissed = accountabilityRows.reduce((s, r) => s + r.missedSessions, 0);
  const totalUnauth = accountabilityRows.reduce((s, r) => s + r.unauthorisedSessions, 0);
  const overallHeldPct =
    totalHeld + totalMissed === 0
      ? 100
      : Math.round((totalHeld / (totalHeld + totalMissed)) * 1000) / 10;
  const atRiskTotal = eligibilityRows.filter((r) => r.atRisk && r.heldSessions > 0).length;

  async function triggerEarlyWarning() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/notifications/early-warning", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({}),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to dispatch notices");
      setNotice(
        `Early-warning sweep completed: ${body.noticesSent} student(s) notified (${body.skippedDuplicates} already notified in last 7 days).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to dispatch early-warning notices");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {error ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      ) : null}

      {/* Top KPI Summary Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs">
          <p className="text-xs text-slate-500">Held vs Scheduled</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">{overallHeldPct}%</p>
          <p className="text-[11px] text-slate-500">{totalHeld} held &middot; {totalMissed} missed</p>
        </div>
        <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs">
          <p className="text-xs text-slate-500">At-Risk (&lt;{earlyWarningThresholdPct}%)</p>
          <p className="mt-1 text-2xl font-bold text-amber-700">{atRiskTotal}</p>
          <p className="text-[11px] text-slate-500">Eligibility min: {eligibilityThresholdPct}%</p>
        </div>
        <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs">
          <p className="text-xs text-slate-500">Unauthorised Sessions</p>
          <p className="mt-1 text-2xl font-bold text-rose-700">{totalUnauth}</p>
          <p className="text-[11px] text-slate-500">Flagged outside schedule</p>
        </div>
        <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs">
          <p className="text-xs text-slate-500">Student-Course Rows</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">{eligibilityRows.length}</p>
          <p className="text-[11px] text-slate-500">Cancelled classes excluded</p>
        </div>
      </section>

      {/* 1. Lecturer Held-vs-Scheduled & Punctuality */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Lecturer Accountability &amp; Punctuality
            </h2>
            <p className="text-xs text-slate-500">
              Held vs scheduled metrics derived live from class sessions (cancelled excluded).
            </p>
          </div>
          <a
            href="/api/reports/lecturer-accountability?format=csv"
            className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center"
            style={{ backgroundColor: "var(--brand-primary)" }}
          >
            Export Accountability CSV
          </a>
        </div>

        {accountabilityRows.length === 0 ? (
          <p className="text-sm text-slate-500">No class sessions generated in your scope yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Course</th>
                  <th className="py-2 pr-3">Lecturer</th>
                  <th className="py-2 pr-3">Held</th>
                  <th className="py-2 pr-3">Missed</th>
                  <th className="py-2 pr-3">Cancelled</th>
                  <th className="py-2 pr-3">Unauth.</th>
                  <th className="py-2 pr-3">Held %</th>
                  <th className="py-2">Avg Delay</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {accountabilityRows.map((r) => (
                  <tr key={`${r.lecturerId}-${r.offeringId}`}>
                    <td className="py-2.5 pr-3 font-mono font-semibold text-slate-900">
                      {r.courseCode}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700">{r.lecturerName}</td>
                    <td className="py-2.5 pr-3 font-semibold text-emerald-700">{r.heldSessions}</td>
                    <td className="py-2.5 pr-3 font-semibold text-rose-700">{r.missedSessions}</td>
                    <td className="py-2.5 pr-3 text-slate-500">{r.cancelledSessions}</td>
                    <td className="py-2.5 pr-3 text-amber-700">{r.unauthorisedSessions}</td>
                    <td className="py-2.5 pr-3 font-bold">{r.heldVsScheduledPct}%</td>
                    <td className="py-2.5 text-xs text-slate-600">
                      {r.avgOpenDelayMin !== null ? `${r.avgOpenDelayMin} min` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Student Attendance Percentage & Exam Eligibility */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Student Attendance &amp; Exam Eligibility ({filteredEligibility.length})
            </h2>
            <p className="text-xs text-slate-500">
              Threshold: {eligibilityThresholdPct}% eligible &middot; Early warning below{" "}
              {earlyWarningThresholdPct}%.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canRunEarlyWarning ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void triggerEarlyWarning()}
                className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-amber-950 bg-amber-100 hover:bg-amber-200 cursor-pointer disabled:opacity-60"
              >
                {busy ? "Sending..." : "Send Early-Warning Notices"}
              </button>
            ) : null}
            <a
              href="/api/reports/eligibility?format=csv"
              className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center"
              style={{ backgroundColor: "var(--brand-accent)" }}
            >
              Export Eligibility CSV
            </a>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter by matric no, student name, or course code..."
            className="flex-1 min-w-56 rounded-xl border border-slate-300 px-3 py-2 text-xs"
          />
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={onlyAtRisk}
              onChange={(e) => setOnlyAtRisk(e.target.checked)}
            />
            Show at-risk only (&lt;{earlyWarningThresholdPct}%)
          </label>
        </div>

        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-sm text-left border-collapse">
            <thead className="sticky top-0 bg-white">
              <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <th className="py-2 pr-3">Matric No</th>
                <th className="py-2 pr-3">Student</th>
                <th className="py-2 pr-3">Course</th>
                <th className="py-2 pr-3">Attended / Held</th>
                <th className="py-2 pr-3">%</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredEligibility.slice(0, 150).map((row) => (
                <tr key={`${row.studentId}-${row.offeringId}`}>
                  <td className="py-2 pr-3 font-mono text-xs text-slate-800">{row.matricNo}</td>
                  <td className="py-2 pr-3 text-slate-900">{row.studentName}</td>
                  <td className="py-2 pr-3 font-mono text-xs font-semibold">{row.courseCode}</td>
                  <td className="py-2 pr-3 text-xs text-slate-700">
                    {row.attendedCount} / {row.heldSessions}
                    {row.cancelledSessions > 0 ? ` (${row.cancelledSessions} canc.)` : ""}
                  </td>
                  <td className="py-2 pr-3 font-bold">{row.attendancePct}%</td>
                  <td className="py-2">
                    <span
                      className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded-full ${
                        !row.eligible
                          ? "bg-rose-100 text-rose-900"
                          : row.atRisk
                            ? "bg-amber-100 text-amber-900"
                            : "bg-emerald-100 text-emerald-900"
                      }`}
                    >
                      {!row.eligible ? "Ineligible" : row.atRisk ? "At Risk" : "Eligible"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3. Operational Telemetry & Per-Venue Health (Admin & Auditor only, Section 18) */}
      {canViewAuditLog && metrics ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Operational Telemetry &amp; Venue Health
              </h2>
              <p className="text-xs text-slate-500">
                Live scan latency, rate-limit protection, and per-venue flagged rates (Section 18).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`text-[11px] font-semibold uppercase px-2.5 py-1 rounded-full ${
                  metrics.process.errorAlert.alertActive
                    ? "bg-rose-100 text-rose-900"
                    : "bg-emerald-100 text-emerald-900"
                }`}
              >
                {metrics.process.errorAlert.alertActive ? "Error Spike Alert" : "System Healthy"}
              </span>
              <button
                type="button"
                disabled={refreshingMetrics}
                onClick={() => void refreshMetrics()}
                className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 cursor-pointer disabled:opacity-60"
              >
                {refreshingMetrics ? "Refreshing..." : "Refresh Metrics"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-slate-500">Scan Validate p95</p>
              <p className="mt-1 text-lg font-bold text-slate-900">
                {metrics.process.latency.scanValidate.p95Ms} ms
              </p>
              <p className="text-[11px] text-slate-500">
                p50: {metrics.process.latency.scanValidate.p50Ms} ms (n=
                {metrics.process.latency.scanValidate.count})
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-slate-500">Scan Submit p95</p>
              <p className="mt-1 text-lg font-bold text-slate-900">
                {metrics.process.latency.scanSubmit.p95Ms} ms
              </p>
              <p className="text-[11px] text-slate-500">
                p50: {metrics.process.latency.scanSubmit.p50Ms} ms (n=
                {metrics.process.latency.scanSubmit.count})
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-slate-500">Rate-Limit Blocks (24h)</p>
              <p className="mt-1 text-lg font-bold text-amber-800">
                {metrics.database.securityEvents24h.rateLimitedCount}
              </p>
              <p className="text-[11px] text-slate-500">
                Process blocks: {metrics.process.counters.rateLimitBlocked}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-slate-500">Face Avg Score</p>
              <p className="mt-1 text-lg font-bold text-slate-900">
                {metrics.database.faceVerification.avgScore !== null
                  ? metrics.database.faceVerification.avgScore.toFixed(3)
                  : "—"}
              </p>
              <p className="text-[11px] text-slate-500">
                Scored: {metrics.database.faceVerification.scoredCount} &middot; Liveness fails:{" "}
                {metrics.database.faceVerification.livenessFailedCount}
              </p>
            </div>
          </div>

          {metrics.database.venueFailureRates.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 uppercase text-slate-500">
                    <th className="py-2 pr-3">Venue</th>
                    <th className="py-2 pr-3">Total Scans</th>
                    <th className="py-2 pr-3">Clean</th>
                    <th className="py-2 pr-3">Pending Review</th>
                    <th className="py-2 pr-3">Rejected</th>
                    <th className="py-2 pr-3">Low Proximity</th>
                    <th className="py-2">Flagged %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.database.venueFailureRates.map((v) => (
                    <tr key={v.venueId}>
                      <td className="py-2 pr-3 font-semibold text-slate-900">{v.venueName}</td>
                      <td className="py-2 pr-3">{v.totalRecords}</td>
                      <td className="py-2 pr-3 text-emerald-700 font-medium">{v.cleanRecords}</td>
                      <td className="py-2 pr-3 text-amber-800">{v.pendingReviewRecords}</td>
                      <td className="py-2 pr-3 text-rose-700">{v.rejectedRecords}</td>
                      <td className="py-2 pr-3 text-slate-600">{v.lowProximityRecords}</td>
                      <td className="py-2 font-bold">{v.flaggedRatePct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 4. Immutable Audit Log Viewer (Admin & Auditor only) */}
      {canViewAuditLog ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
          <h2 className="text-base font-bold text-slate-900">
            Immutable Audit Log (Latest {auditEntries.length})
          </h2>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 uppercase text-slate-500">
                  <th className="py-2 pr-3">Time ({timezone})</th>
                  <th className="py-2 pr-3">Actor</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Entity</th>
                  <th className="py-2">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditEntries.map((e) => (
                  <tr key={e.id}>
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-600">
                      {new Intl.DateTimeFormat("en-NG", {
                        timeZone: timezone,
                        dateStyle: "short",
                        timeStyle: "medium",
                      }).format(new Date(e.at))}
                    </td>
                    <td className="py-2 pr-3 text-slate-800">{e.actor_name ?? "System"}</td>
                    <td className="py-2 pr-3 font-mono font-semibold text-slate-900">{e.action}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600">
                      {e.entity_type}:{e.entity_id.slice(0, 8)}
                    </td>
                    <td className="py-2 font-mono text-slate-500">{e.ip ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
