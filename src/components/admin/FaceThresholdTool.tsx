"use client";

import { useState } from "react";

interface FaceMetricsData {
  faceVerificationEnabled: boolean;
  faceMatchThreshold: number;
  portalPhotoMatchThreshold: number;
  retentionDays: number;
  totalScoredScans: number;
  histogram: Array<{ range: string; count: number }>;
  pendingEnrolments: Array<{
    student_id: string;
    matric_no: string;
    name: string;
    portal_match_score: number | null;
    enrolled_at: string;
  }>;
  flaggedCaptures: {
    active_captures: number;
    expired_unpurged: number;
  };
}

interface FaceThresholdToolProps {
  csrfToken: string;
  initialMetrics: FaceMetricsData;
}

export function FaceThresholdTool({ csrfToken, initialMetrics }: FaceThresholdToolProps) {
  const [metrics, setMetrics] = useState(initialMetrics);
  const [threshold, setThreshold] = useState(String(initialMetrics.faceMatchThreshold));
  const [portalThreshold, setPortalThreshold] = useState(
    String(initialMetrics.portalPhotoMatchThreshold),
  );
  const [enabled, setEnabled] = useState(initialMetrics.faceVerificationEnabled);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function saveSetting(key: string, value: unknown) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ key, value, scope: "global" }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to update setting");
      setMessage(`Updated ${key} to ${String(value)}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save setting");
    } finally {
      setBusy(false);
    }
  }

  async function decideEnrolment(studentId: string, decision: "active" | "revoked") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/face/enrolments/${studentId}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) throw new Error("Failed to update enrolment");
      setMetrics((prev) => ({
        ...prev,
        pendingEnrolments: prev.pendingEnrolments.filter((p) => p.student_id !== studentId),
      }));
      setMessage(`Enrolment marked "${decision}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Decision failed");
    } finally {
      setBusy(false);
    }
  }

  async function runPurge() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/face/retention-purge", {
        method: "POST",
        headers: { "x-csrf-token": csrfToken },
        credentials: "same-origin",
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Purge failed");
      setMessage(`Retention purge completed: ${body.purgedCount} expired capture(s) erased.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Purge failed");
    } finally {
      setBusy(false);
    }
  }

  const maxBin = Math.max(1, ...metrics.histogram.map((b) => b.count));

  return (
    <div className="space-y-6">
      {error ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      ) : null}
      {message ? (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      ) : null}

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-bold text-slate-900">
              Face Match Threshold Tuning &amp; Policy
            </h1>
            <p className="text-xs text-slate-500">
              Tune pilot thresholds live without redeploying (Section 9 &amp; 13).
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => {
                setEnabled(e.target.checked);
                void saveSetting("FACE_VERIFICATION_ENABLED", e.target.checked);
              }}
            />
            Enforce Face Verification at Scan
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
            <label className="block text-xs font-semibold text-slate-700">
              Scan Face Match Threshold (0.10–0.99)
              <input
                type="number"
                step="0.01"
                min="0.1"
                max="0.99"
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveSetting("FACE_MATCH_THRESHOLD", Number(threshold))}
              className="min-h-10 px-4 rounded-xl text-xs font-semibold text-white cursor-pointer"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              Save Scan Threshold
            </button>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
            <label className="block text-xs font-semibold text-slate-700">
              Portal Photo Enrolment Match Threshold
              <input
                type="number"
                step="0.01"
                min="0.1"
                max="0.99"
                value={portalThreshold}
                onChange={(e) => setPortalThreshold(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveSetting("PORTAL_PHOTO_MATCH_THRESHOLD", Number(portalThreshold))}
              className="min-h-10 px-4 rounded-xl text-xs font-semibold text-white cursor-pointer"
              style={{ backgroundColor: "var(--brand-accent)" }}
            >
              Save Portal Photo Threshold
            </button>
          </div>
        </div>
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Pilot Score Distribution ({metrics.totalScoredScans} scored scans)
            </h2>
            <p className="text-xs text-slate-500">
              Inspect score clustering to balance False Accept Rate vs False Reject Rate.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runPurge()}
            className="min-h-10 px-3.5 rounded-xl text-xs font-semibold bg-amber-100 hover:bg-amber-200 text-amber-950 cursor-pointer"
          >
            Purge Expired Captures ({metrics.flaggedCaptures.expired_unpurged})
          </button>
        </div>

        <div className="grid grid-cols-10 gap-2 items-end h-36 pt-4">
          {metrics.histogram.map((bin) => (
            <div key={bin.range} className="flex flex-col items-center gap-1 h-full justify-end">
              <span className="text-[10px] font-mono text-slate-600">{bin.count}</span>
              <div
                className="w-full rounded-t-md transition-all"
                style={{
                  height: `${Math.max(4, Math.round((bin.count / maxBin) * 100))}%`,
                  backgroundColor: "var(--brand-primary)",
                }}
              />
              <span className="text-[10px] font-mono text-slate-500">{bin.range.slice(0, 3)}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-slate-900">
          Pending Portal-Photo Enrolment Reviews ({metrics.pendingEnrolments.length})
        </h2>
        {metrics.pendingEnrolments.length === 0 ? (
          <p className="text-sm text-slate-500">No enrolments awaiting manual photo verification.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {metrics.pendingEnrolments.map((p) => (
              <div
                key={p.student_id}
                className="py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    {p.name} <span className="font-mono text-xs text-slate-500">({p.matric_no})</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    Portal match score:{" "}
                    <strong>
                      {p.portal_match_score !== null ? p.portal_match_score.toFixed(3) : "n/a"}
                    </strong>
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void decideEnrolment(p.student_id, "active")}
                    className="min-h-9 px-3 rounded-lg text-xs font-semibold text-white bg-emerald-700 cursor-pointer"
                  >
                    Approve Template
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void decideEnrolment(p.student_id, "revoked")}
                    className="min-h-9 px-3 rounded-lg text-xs font-semibold text-white bg-rose-700 cursor-pointer"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
