"use client";

import { useState } from "react";

interface OverrideRow {
  id: string;
  student_matric: string;
  student_name: string;
  requested_by_name: string;
  course_code: string;
  department_code: string;
  session_date: string;
  reason_code: string;
  note: string | null;
  status: string;
}

interface DisputeRow {
  id: string;
  student_matric: string;
  student_name: string;
  course_code: string;
  department_code: string;
  session_date: string;
  record_status: string;
  note: string | null;
  status: string;
}

interface AbsentEvidenceRow {
  session_id: string;
  session_date: string;
  scheduled_start: string;
  session_state: string;
  course_code: string;
  course_title: string;
  department_code: string;
  venue_name: string;
  lecturer_name: string;
  confirmation_count: number;
  high_confidence_count: number;
  network_matched_count: number;
}

interface HodOversightPanelProps {
  csrfToken: string;
  canDecide: boolean;
  initialOverrides: OverrideRow[];
  initialDisputes: DisputeRow[];
  absentEvidence: AbsentEvidenceRow[];
}

export function HodOversightPanel({
  csrfToken,
  canDecide,
  initialOverrides,
  initialDisputes,
  absentEvidence,
}: HodOversightPanelProps) {
  const [overrides, setOverrides] = useState(initialOverrides);
  const [disputes, setDisputes] = useState(initialDisputes);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decideOverride(id: string, decision: "approved" | "rejected") {
    setBusyId(id);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/overrides/${id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ decision, decision_note: notes[id] || undefined }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Override decision failed");
      setOverrides((prev) => prev.map((o) => (o.id === id ? { ...o, status: decision } : o)));
      setMessage(`Manual override ${decision} and audited.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusyId(null);
    }
  }

  async function decideDisputeItem(
    id: string,
    decision: "resolved_present" | "resolved_late" | "rejected",
  ) {
    setBusyId(id);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/disputes/${id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ decision, decision_note: notes[id] || undefined }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Dispute decision failed");
      setDisputes((prev) => prev.map((d) => (d.id === id ? { ...d, status: decision } : d)));
      setMessage(`Dispute updated to "${decision}" and audited.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusyId(null);
    }
  }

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

      {/* 1. Aggregated Lecturer Absent Evidence */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Aggregated &ldquo;Lecturer Absent&rdquo; Evidence ({absentEvidence.length})
          </h2>
          <p className="text-xs text-slate-500">
            Proximity-verified confirmations submitted by registered students at the venue when a
            scheduled class was not opened.
          </p>
        </div>

        {absentEvidence.length === 0 ? (
          <p className="text-sm text-slate-500">No lecturer-absent confirmations recorded.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-4">Course &amp; Date</th>
                  <th className="py-2 pr-4">Lecturer</th>
                  <th className="py-2 pr-4">Venue</th>
                  <th className="py-2 pr-4">Confirmations</th>
                  <th className="py-2">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {absentEvidence.map((row) => (
                  <tr key={row.session_id}>
                    <td className="py-2.5 pr-4">
                      <span className="font-mono font-bold text-slate-900">{row.course_code}</span>{" "}
                      <span className="text-xs text-slate-500">({row.session_date})</span>
                    </td>
                    <td className="py-2.5 pr-4 text-slate-800">{row.lecturer_name}</td>
                    <td className="py-2.5 pr-4 text-slate-600">{row.venue_name}</td>
                    <td className="py-2.5 pr-4">
                      <span className="font-bold text-rose-700">{row.confirmation_count}</span>{" "}
                      <span className="text-xs text-slate-500">
                        ({row.high_confidence_count} high-conf, {row.network_matched_count} Wi-Fi)
                      </span>
                    </td>
                    <td className="py-2.5">
                      <span className="text-xs font-semibold uppercase px-2 py-0.5 rounded-full bg-rose-100 text-rose-900">
                        {row.session_state}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Manual Overrides (especially above-cap pending HOD approval) */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-slate-900">
          Manual Overrides ({overrides.length})
        </h2>
        {overrides.length === 0 ? (
          <p className="text-sm text-slate-500">No manual overrides logged yet.</p>
        ) : (
          <div className="space-y-3">
            {overrides.map((o) => (
              <div key={o.id} className="rounded-xl border border-slate-200 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900">
                    {o.student_name}{" "}
                    <span className="font-mono text-xs text-slate-500">({o.student_matric})</span>
                    {" · "}
                    <span className="font-mono">{o.course_code}</span>
                  </p>
                  <span
                    className={`text-xs font-semibold uppercase px-2 py-0.5 rounded-full ${
                      o.status === "pending_hod_approval"
                        ? "bg-amber-100 text-amber-900"
                        : o.status === "approved"
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-rose-100 text-rose-900"
                    }`}
                  >
                    {o.status.replaceAll("_", " ")}
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  Reason: <strong className="font-mono">{o.reason_code}</strong> &middot; Requested
                  by {o.requested_by_name} on {o.session_date}
                  {o.note ? ` — "${o.note}"` : ""}
                </p>

                {canDecide && o.status === "pending_hod_approval" ? (
                  <div className="pt-2 flex flex-wrap gap-2">
                    <input
                      type="text"
                      placeholder="HOD decision note..."
                      value={notes[o.id] ?? ""}
                      onChange={(e) => setNotes((p) => ({ ...p, [o.id]: e.target.value }))}
                      className="flex-1 min-w-44 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busyId === o.id}
                      onClick={() => void decideOverride(o.id, "approved")}
                      className="min-h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-emerald-700 cursor-pointer"
                    >
                      Approve Override
                    </button>
                    <button
                      type="button"
                      disabled={busyId === o.id}
                      onClick={() => void decideOverride(o.id, "rejected")}
                      className="min-h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-rose-700 cursor-pointer"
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

      {/* 3. Student Disputes */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-slate-900">Student Disputes ({disputes.length})</h2>
        {disputes.length === 0 ? (
          <p className="text-sm text-slate-500">No attendance disputes submitted.</p>
        ) : (
          <div className="space-y-3">
            {disputes.map((d) => (
              <div key={d.id} className="rounded-xl border border-slate-200 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900">
                    {d.student_name}{" "}
                    <span className="font-mono text-xs text-slate-500">({d.student_matric})</span>
                    {" · "}
                    <span className="font-mono">{d.course_code}</span> ({d.session_date})
                  </p>
                  <span className="text-xs font-semibold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-800">
                    {d.status.replaceAll("_", " ")}
                  </span>
                </div>
                {d.note ? <p className="text-xs text-slate-700">Student note: &ldquo;{d.note}&rdquo;</p> : null}

                {canDecide && d.status === "submitted" ? (
                  <div className="pt-2 flex flex-wrap gap-2">
                    <input
                      type="text"
                      placeholder="Resolution note..."
                      value={notes[d.id] ?? ""}
                      onChange={(e) => setNotes((p) => ({ ...p, [d.id]: e.target.value }))}
                      className="flex-1 min-w-44 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => void decideDisputeItem(d.id, "resolved_present")}
                      className="min-h-9 px-3 rounded-lg text-xs font-semibold text-white bg-emerald-700 cursor-pointer"
                    >
                      Mark Present
                    </button>
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => void decideDisputeItem(d.id, "resolved_late")}
                      className="min-h-9 px-3 rounded-lg text-xs font-semibold text-white bg-amber-600 cursor-pointer"
                    >
                      Mark Late
                    </button>
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => void decideDisputeItem(d.id, "rejected")}
                      className="min-h-9 px-3 rounded-lg text-xs font-semibold text-white bg-rose-700 cursor-pointer"
                    >
                      Uphold Rejection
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
