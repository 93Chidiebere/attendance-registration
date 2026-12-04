"use client";

import { useState } from "react";

export interface RescheduleQueueItem {
  id: string;
  course_code: string;
  course_title: string;
  department_code: string;
  requested_by_name: string;
  original_start: string | null;
  new_start: string;
  new_end: string;
  new_venue_name: string;
  reason: string;
  status: "submitted" | "approved" | "rejected";
  decision_note: string | null;
}

export interface HodAlertItem {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  sent_at: string;
}

interface HodRescheduleQueueProps {
  csrfToken: string;
  timezone: string;
  initialRequests: RescheduleQueueItem[];
  alerts: HodAlertItem[];
}

export function HodRescheduleQueue({
  csrfToken,
  timezone,
  initialRequests,
  alerts,
}: HodRescheduleQueueProps) {
  const [requests, setRequests] = useState<RescheduleQueueItem[]>(initialRequests);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function fmtDateTime(iso: string | null) {
    if (!iso) return "—";
    return new Intl.DateTimeFormat("en-NG", {
      timeZone: timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  }

  async function decide(id: string, decision: "approved" | "rejected") {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/reschedule-requests/${id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ decision, decision_note: notes[id] || undefined }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Decision failed");
      setRequests((prev) =>
        prev.map((r) =>
          r.id === id ? { ...r, status: decision, decision_note: notes[id] ?? null } : r,
        ),
      );
      setNotice(
        decision === "approved"
          ? `Reschedule approved. New class session created and ${body.notifiedStudents} student(s) notified.`
          : "Reschedule request rejected.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Decision failed");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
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

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-slate-900">
          Reschedule Requests ({requests.length})
        </h2>
        {requests.length === 0 ? (
          <p className="text-sm text-slate-500">No reschedule requests in your department queue.</p>
        ) : (
          <div className="space-y-3">
            {requests.map((r) => (
              <div
                key={r.id}
                className="rounded-xl border border-slate-200 p-4 flex flex-col gap-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-sm font-bold text-slate-900">
                      {r.course_code}
                    </span>{" "}
                    <span className="text-xs text-slate-500">({r.department_code})</span>
                    <span className="ml-2 text-xs font-semibold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-800">
                      {r.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">Requested by {r.requested_by_name}</p>
                </div>

                <p className="text-xs text-slate-600">
                  Original: {fmtDateTime(r.original_start)} &rarr; Proposed:{" "}
                  <strong>
                    {fmtDateTime(r.new_start)} &ndash; {fmtDateTime(r.new_end)}
                  </strong>{" "}
                  at <strong>{r.new_venue_name}</strong>
                </p>
                <p className="text-sm text-slate-800">Reason: {r.reason}</p>

                {r.status === "submitted" ? (
                  <div className="pt-2 flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      placeholder="Optional decision note..."
                      value={notes[r.id] ?? ""}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      className="flex-1 min-w-48 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => decide(r.id, "approved")}
                      className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 cursor-pointer"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => decide(r.id, "rejected")}
                      className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer"
                    >
                      Reject
                    </button>
                  </div>
                ) : r.decision_note ? (
                  <p className="text-xs text-slate-500">Decision note: {r.decision_note}</p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-slate-900">
          Missed &amp; Unauthorised Session Alerts ({alerts.length})
        </h2>
        {alerts.length === 0 ? (
          <p className="text-sm text-slate-500">No accountability alerts recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {alerts.map((a) => (
              <li key={a.id} className="py-2.5 flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-xs font-bold text-rose-800">{a.type}</p>
                  <p className="text-xs text-slate-600">
                    {String(a.payload.courseCode ?? "")} &middot;{" "}
                    {String(a.payload.lecturerName ?? "")}{" "}
                    {a.payload.reason ? `(${String(a.payload.reason)})` : ""}
                  </p>
                </div>
                <span className="text-xs text-slate-500 shrink-0">{fmtDateTime(a.sent_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
