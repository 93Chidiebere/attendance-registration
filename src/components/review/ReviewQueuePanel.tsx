"use client";

import { useState } from "react";
import type { ReviewDecision, ReviewQueueRecord } from "@/lib/review/service";

interface ReviewQueuePanelProps {
  csrfToken: string;
  timezone: string;
  canDecide: boolean;
  initialItems: ReviewQueueRecord[];
}

export function ReviewQueuePanel({
  csrfToken,
  timezone,
  canDecide,
  initialItems,
}: ReviewQueuePanelProps) {
  const [items, setItems] = useState<ReviewQueueRecord[]>(initialItems);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function fmtTime(iso: string) {
    return new Intl.DateTimeFormat("en-NG", {
      timeZone: timezone,
      dateStyle: "short",
      timeStyle: "medium",
    }).format(new Date(iso));
  }

  async function resolveRecord(recordId: string, decision: ReviewDecision) {
    setBusyId(recordId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/review/${recordId}/decision`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({ decision, note: notes[recordId]?.trim() || undefined }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Could not save review decision");

      setItems((prev) => prev.filter((item) => item.id !== recordId));
      setNotice(`Record resolved as "${decision.toUpperCase()}" and logged in audit trail.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save decision");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      ) : null}

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-bold text-slate-900">
              Flagged &amp; Pending Review Queue ({items.length})
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Scans with medium proximity confidence, denied location, or anti-cheat flags awaiting
              verification.
            </p>
          </div>
        </div>

        {items.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">
            No pending review items in your scope. All recent scans passed high-confidence checks.
          </p>
        ) : (
          <div className="space-y-3">
            {items.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {item.student_name}{" "}
                      <span className="font-mono text-xs text-slate-600">({item.matric_no})</span>
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      <span className="font-mono font-semibold text-slate-800">
                        {item.course_code}
                      </span>{" "}
                      &middot; {item.venue_name} &middot; {fmtTime(item.checked_in_at)}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <span className="text-xs font-semibold uppercase px-2 py-0.5 rounded-full bg-purple-100 text-purple-900">
                      {item.proximity_confidence} confidence
                    </span>
                    <span
                      className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                        item.network_matched
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {item.network_matched ? "Venue Wi-Fi Matched" : "Off Venue Wi-Fi"}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  {item.distance_to_venue_m !== null ? (
                    <span>
                      Distance: <strong>{Math.round(item.distance_to_venue_m)} m</strong>
                    </span>
                  ) : null}
                  {item.gps_accuracy_m !== null ? (
                    <span>
                      GPS Accuracy: <strong>±{Math.round(item.gps_accuracy_m)} m</strong>
                    </span>
                  ) : null}
                  {item.flags.map((flag) => (
                    <span
                      key={flag}
                      className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200"
                    >
                      {flag}
                    </span>
                  ))}
                </div>

                {canDecide ? (
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      placeholder="Optional review note..."
                      value={notes[item.id] ?? ""}
                      onChange={(e) =>
                        setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      className="flex-1 min-w-44 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => resolveRecord(item.id, "present")}
                      className="min-h-10 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 cursor-pointer"
                    >
                      Approve Present
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => resolveRecord(item.id, "late")}
                      className="min-h-10 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 cursor-pointer"
                    >
                      Approve Late
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => resolveRecord(item.id, "rejected")}
                      className="min-h-10 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer"
                    >
                      Reject
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
