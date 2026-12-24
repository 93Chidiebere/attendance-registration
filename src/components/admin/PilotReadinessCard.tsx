"use client";

import { useState } from "react";
import type { PilotReadinessReport, ReadinessCheckStatus } from "@/lib/ops/readiness";

interface PilotReadinessCardProps {
  initialReport: PilotReadinessReport;
}

const BADGE_STYLE: Record<ReadinessCheckStatus, string> = {
  pass: "bg-emerald-100 text-emerald-900",
  warn: "bg-amber-100 text-amber-900",
  fail: "bg-rose-100 text-rose-900",
};

const OVERALL_LABEL: Record<PilotReadinessReport["overallStatus"], { text: string; style: string }> =
  {
    ready: { text: "All Checks Passed — Pilot Ready", style: "bg-emerald-100 text-emerald-900" },
    ready_with_warnings: {
      text: "Operational (Review Pilot Warnings)",
      style: "bg-amber-100 text-amber-900",
    },
    not_ready: { text: "Action Required Before Launch", style: "bg-rose-100 text-rose-900" },
  };

export function PilotReadinessCard({ initialReport }: PilotReadinessCardProps) {
  const [report, setReport] = useState<PilotReadinessReport>(initialReport);
  const [refreshing, setRefreshing] = useState(false);

  async function recheck() {
    setRefreshing(true);
    try {
      const res = await fetch("/api/admin/readiness", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.ok) {
        setReport((await res.json()) as PilotReadinessReport);
      }
    } finally {
      setRefreshing(false);
    }
  }

  const overall = OVERALL_LABEL[report.overallStatus];

  return (
    <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Pilot Launch Pre-Flight Readiness</h2>
          <p className="text-xs text-slate-500">
            Live verification of migrations, audit immutability, security keys, and dataset health
            (Phase 10).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className={`text-[11px] font-semibold uppercase px-2.5 py-1 rounded-full ${overall.style}`}>
            {overall.text}
          </span>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void recheck()}
            className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 cursor-pointer disabled:opacity-60"
          >
            {refreshing ? "Checking..." : "Re-run Checks"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {report.checks.map((check) => (
          <div
            key={check.id}
            className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-start justify-between gap-3"
          >
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900">{check.label}</p>
              <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">{check.detail}</p>
            </div>
            <span
              className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full shrink-0 ${BADGE_STYLE[check.status]}`}
            >
              {check.status}
            </span>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 flex flex-wrap gap-x-5 gap-y-1">
        <span>
          QR TTL: <strong>{report.activePolicy.tokenTtlSeconds}s</strong>
        </span>
        <span>
          Scan Window: <strong>{report.activePolicy.scanWindowMin}m</strong>
        </span>
        <span>
          Eligibility: <strong>{report.activePolicy.eligibilityThresholdPct}%</strong>
        </span>
        <span>
          Face Check: <strong>{report.activePolicy.faceVerificationEnabled ? "ON" : "OFF"}</strong>
        </span>
        <span>
          GPS/Wi-Fi Proximity:{" "}
          <strong>{report.activePolicy.proximityEnforcementEnabled ? "ON" : "SUSPENDED"}</strong>
        </span>
        <span>
          Device Rate Limit: <strong>{report.activePolicy.attemptRateLimitPerDevice}/min</strong>
        </span>
      </div>
    </section>
  );
}
