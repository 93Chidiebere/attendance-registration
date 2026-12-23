"use client";

import { useState } from "react";
import Link from "next/link";
import type { CancellationReasonCode, ClassSessionState } from "@/lib/sessions/state-machine";

export interface LecturerSessionItem {
  id: string;
  offering_id: string;
  course_code: string;
  course_title: string;
  section: string;
  venue_id: string;
  venue_name: string;
  session_date: string;
  scheduled_start: string;
  scheduled_end: string;
  state: ClassSessionState;
  opened_at: string | null;
  closed_at: string | null;
  authorised: boolean;
  unauthorised_reason: string | null;
  note: string | null;
}

interface VenueOption {
  id: string;
  name: string;
  building: string;
}

interface OfferingOption {
  id: string;
  course_code: string;
  course_title: string;
  section: string;
}

interface LecturerWorkspaceProps {
  csrfToken: string;
  timezone: string;
  todayDate: string;
  initialSessions: LecturerSessionItem[];
  venues: VenueOption[];
  offerings?: OfferingOption[];
}

const STATE_STYLES: Record<ClassSessionState, string> = {
  scheduled: "bg-sky-100 text-sky-900",
  open: "bg-emerald-100 text-emerald-900",
  closed: "bg-slate-200 text-slate-800",
  missed: "bg-rose-100 text-rose-900",
  cancelled: "bg-amber-100 text-amber-900",
  rescheduled: "bg-purple-100 text-purple-900",
};

const CANCEL_REASONS: Array<{ value: CancellationReasonCode; label: string }> = [
  { value: "lecturer_illness", label: "Lecturer illness" },
  { value: "public_holiday", label: "Public holiday" },
  { value: "strike", label: "Strike / industrial action" },
  { value: "exam_period", label: "Examination period" },
  { value: "institutional_directive", label: "Institutional directive" },
  { value: "other", label: "Other reason" },
];

export function LecturerWorkspace({
  csrfToken,
  timezone,
  todayDate,
  initialSessions,
  venues,
  offerings = [],
}: LecturerWorkspaceProps) {
  const [sessions, setSessions] = useState<LecturerSessionItem[]>(initialSessions);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [adhocOpen, setAdhocOpen] = useState(false);
  const [adhocOfferingId, setAdhocOfferingId] = useState(offerings[0]?.id ?? "");
  const [adhocVenueId, setAdhocVenueId] = useState(venues[0]?.id ?? "");
  const [adhocDuration, setAdhocDuration] = useState("60");
  const [adhocNote, setAdhocNote] = useState("");

  async function handleStartAdhoc(e: React.FormEvent) {
    e.preventDefault();
    if (!adhocOfferingId || !adhocVenueId) return;
    setBusyId("adhoc");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sessions/adhoc", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({
          offering_id: adhocOfferingId,
          venue_id: adhocVenueId,
          duration_minutes: Number(adhocDuration) || 60,
          note: adhocNote || undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to open ad-hoc session");
      const offering = offerings.find((o) => o.id === adhocOfferingId);
      const venue = venues.find((v) => v.id === adhocVenueId);
      const created: LecturerSessionItem = {
        id: body.session.id,
        offering_id: body.session.offering_id,
        course_code: offering?.course_code ?? "COURSE",
        course_title: offering?.course_title ?? "",
        section: offering?.section ?? "A",
        venue_id: body.session.venue_id,
        venue_name: venue?.name ?? "Venue",
        session_date: body.session.session_date,
        scheduled_start: body.session.scheduled_start,
        scheduled_end: body.session.scheduled_end,
        state: "open",
        opened_at: body.session.opened_at,
        closed_at: null,
        authorised: false,
        unauthorised_reason: body.session.unauthorised_reason ?? "unscheduled_adhoc_session",
        note: body.session.note ?? null,
      };
      setSessions((prev) => [created, ...prev]);
      setAdhocOpen(false);
      setAdhocNote("");
      setNotice("Live ad-hoc session opened (flagged for HOD oversight). Click 'Display Live QR' below!");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start ad-hoc session");
    } finally {
      setBusyId(null);
    }
  }

  const [closeNoteById, setCloseNoteById] = useState<Record<string, string>>({});
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState<CancellationReasonCode>("lecturer_illness");
  const [cancelNote, setCancelNote] = useState("");

  const [rescheduleTargetId, setRescheduleTargetId] = useState<string | null>(null);
  const [resDate, setResDate] = useState(todayDate);
  const [resStart, setResStart] = useState("10:00");
  const [resEnd, setResEnd] = useState("12:00");
  const [resVenueId, setResVenueId] = useState(venues[0]?.id ?? "");
  const [resReason, setResReason] = useState("");

  const [overrideTargetId, setOverrideTargetId] = useState<string | null>(null);
  const [overrideMatric, setOverrideMatric] = useState("");
  const [overrideReason, setOverrideReason] = useState("dead_battery");
  const [overrideNote, setOverrideNote] = useState("");

  async function handleOverrideSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!overrideTargetId) return;
    setBusyId(overrideTargetId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/sessions/${overrideTargetId}/override`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({
          student_id_or_matric: overrideMatric,
          reason_code: overrideReason,
          note: overrideNote || undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Override failed");
      setOverrideTargetId(null);
      setOverrideMatric("");
      setOverrideNote("");
      setNotice(body.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Manual override failed");
    } finally {
      setBusyId(null);
    }
  }

  function fmtTime(iso: string) {
    return new Intl.DateTimeFormat("en-NG", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  }

  async function handleOpen(sessionId: string, forceUnauthorised = false) {
    setBusyId(sessionId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/sessions/${sessionId}/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ forceUnauthorised }),
      });
      const body = await res.json();
      if (!res.ok) {
        if (body?.error?.code === "OUTSIDE_OPEN_WINDOW" && !forceUnauthorised) {
          setError(
            `${body.error.message} If you still proceed outside the approved window, it will be flagged to your HOD.`,
          );
          return;
        }
        throw new Error(body?.error?.message ?? "Failed to open session");
      }
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                state: "open",
                opened_at: body.session.opened_at,
                authorised: body.session.authorised,
                unauthorised_reason: body.session.unauthorised_reason,
              }
            : s,
        ),
      );
      setNotice(
        body.session.authorised
          ? "Class session opened."
          : "Session opened outside approved timing — flagged to HOD.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open session");
    } finally {
      setBusyId(null);
    }
  }

  async function handleClose(sessionId: string) {
    setBusyId(sessionId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/sessions/${sessionId}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ note: closeNoteById[sessionId] || undefined }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to close session");
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? { ...s, state: "closed", closed_at: body.session.closed_at, note: body.session.note }
            : s,
        ),
      );
      setNotice("Class session closed cleanly.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to close session");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancelSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelTargetId) return;
    setBusyId(cancelTargetId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/sessions/${cancelTargetId}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ reason_code: cancelReason, note: cancelNote || undefined }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to cancel session");
      setSessions((prev) =>
        prev.map((s) => (s.id === cancelTargetId ? { ...s, state: "cancelled" } : s)),
      );
      setCancelTargetId(null);
      setCancelNote("");
      setNotice(
        `Session cancelled (${body.notifiedStudents} registered student(s) notified; excluded from attendance %).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel session");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRescheduleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!rescheduleTargetId) return;
    setBusyId(rescheduleTargetId);
    setError(null);
    setNotice(null);
    try {
      // Africa/Lagos is UTC+01:00 year-round (no DST)
      const newStartIso = `${resDate}T${resStart}:00+01:00`;
      const newEndIso = `${resDate}T${resEnd}:00+01:00`;

      const res = await fetch("/api/reschedule-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({
          class_session_id: rescheduleTargetId,
          new_start: newStartIso,
          new_end: newEndIso,
          new_venue_id: resVenueId,
          reason: resReason,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Reschedule request rejected");
      setRescheduleTargetId(null);
      setResReason("");
      setNotice("Reschedule request submitted for HOD approval.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reschedule request failed");
    } finally {
      setBusyId(null);
    }
  }

  const todaysSessions = sessions.filter((s) => s.session_date === todayDate);
  const upcomingSessions = sessions.filter((s) => s.session_date !== todayDate);

  function renderSessionCard(s: LecturerSessionItem) {
    return (
      <div
        key={s.id}
        className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-sm font-bold text-slate-900">
                {s.course_code} ({s.section})
              </span>
              <span
                className={`text-xs font-semibold uppercase px-2 py-0.5 rounded-full ${STATE_STYLES[s.state]}`}
              >
                {s.state}
              </span>
              {!s.authorised ? (
                <span className="text-xs font-semibold uppercase px-2 py-0.5 rounded-full bg-red-600 text-white">
                  Unauthorised Timing
                </span>
              ) : null}
            </div>
            <p className="text-sm text-slate-700 mt-0.5">{s.course_title}</p>
            <p className="text-xs text-slate-500 mt-0.5">
              {s.session_date} &middot; {fmtTime(s.scheduled_start)}&ndash;{fmtTime(s.scheduled_end)}{" "}
              &middot; {s.venue_name}
            </p>
            {s.note ? (
              <p className="text-xs text-slate-600 mt-1 italic">Topic note: {s.note}</p>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2">
            {s.state === "scheduled" ? (
              <>
                <button
                  type="button"
                  disabled={busyId === s.id}
                  onClick={() => handleOpen(s.id, false)}
                  className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: "var(--brand-primary)" }}
                >
                  Open Session
                </button>
                <button
                  type="button"
                  disabled={busyId === s.id}
                  onClick={() => {
                    setRescheduleTargetId(s.id);
                    setCancelTargetId(null);
                  }}
                  className="min-h-10 px-3 py-2 rounded-xl text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 cursor-pointer"
                >
                  Reschedule
                </button>
                <button
                  type="button"
                  disabled={busyId === s.id}
                  onClick={() => {
                    setCancelTargetId(s.id);
                    setRescheduleTargetId(null);
                  }}
                  className="min-h-10 px-3 py-2 rounded-xl text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 cursor-pointer"
                >
                  Cancel
                </button>
              </>
            ) : null}

            {s.state === "open" ? (
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/lecturer/sessions/${s.id}/qr`}
                  className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center shadow-xs"
                  style={{ backgroundColor: "var(--brand-accent)" }}
                >
                  Display Live QR
                </Link>
                <input
                  type="text"
                  placeholder="Optional topic covered..."
                  value={closeNoteById[s.id] ?? ""}
                  onChange={(e) =>
                    setCloseNoteById((prev) => ({ ...prev, [s.id]: e.target.value }))
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <button
                  type="button"
                  disabled={busyId === s.id}
                  onClick={() => handleClose(s.id)}
                  className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer"
                >
                  Close Session
                </button>
              </div>
            ) : null}

            {s.state === "open" || s.state === "closed" ? (
              <button
                type="button"
                onClick={() => {
                  setOverrideTargetId(overrideTargetId === s.id ? null : s.id);
                  setCancelTargetId(null);
                  setRescheduleTargetId(null);
                }}
                className="min-h-10 px-3 py-2 rounded-xl text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 cursor-pointer"
              >
                Manual Override
              </button>
            ) : null}
          </div>
        </div>

        {overrideTargetId === s.id ? (
          <form onSubmit={handleOverrideSubmit} className="pt-3 border-t border-slate-100 space-y-2">
            <p className="text-xs font-semibold text-slate-800">
              Individual Manual Override (Audited &amp; Capped per Semester — No Bulk Mark)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                required
                value={overrideMatric}
                onChange={(e) => setOverrideMatric(e.target.value)}
                placeholder="Student Matric No (e.g. TU/2023/CSC/0042)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
              />
              <select
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                <option value="dead_battery">Dead battery</option>
                <option value="lost_phone">Lost phone</option>
                <option value="technical_failure">Technical failure</option>
                <option value="non_biometric_verified">Non-biometric verified</option>
                <option value="medical_exception">Medical exception</option>
                <option value="other">Other</option>
              </select>
              <input
                value={overrideNote}
                onChange={(e) => setOverrideNote(e.target.value)}
                placeholder="Optional note"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setOverrideTargetId(null)}
                className="px-3 py-1.5 text-xs text-slate-600 cursor-pointer"
              >
                Dismiss
              </button>
              <button
                type="submit"
                disabled={busyId === s.id}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer"
                style={{ backgroundColor: "var(--brand-primary)" }}
              >
                Submit Override
              </button>
            </div>
          </form>
        ) : null}

        {cancelTargetId === s.id ? (
          <form onSubmit={handleCancelSubmit} className="pt-3 border-t border-slate-100 space-y-2">
            <p className="text-xs font-semibold text-slate-800">Cancel Scheduled Class</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value as CancellationReasonCode)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                {CANCEL_REASONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
              <input
                value={cancelNote}
                onChange={(e) => setCancelNote(e.target.value)}
                placeholder="Optional note for students"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setCancelTargetId(null)}
                className="px-3 py-1.5 text-xs text-slate-600 cursor-pointer"
              >
                Dismiss
              </button>
              <button
                type="submit"
                disabled={busyId === s.id}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-700 cursor-pointer"
              >
                Confirm Cancellation
              </button>
            </div>
          </form>
        ) : null}

        {rescheduleTargetId === s.id ? (
          <form onSubmit={handleRescheduleSubmit} className="pt-3 border-t border-slate-100 space-y-2">
            <p className="text-xs font-semibold text-slate-800">
              Request Reschedule (Subject to HOD Approval &amp; Allowed Teaching Hours)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="date"
                required
                value={resDate}
                onChange={(e) => setResDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              />
              <input
                type="time"
                required
                value={resStart}
                onChange={(e) => setResStart(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              />
              <input
                type="time"
                required
                value={resEnd}
                onChange={(e) => setResEnd(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              />
              <select
                required
                value={resVenueId}
                onChange={(e) => setResVenueId(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs bg-white"
              >
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <input
              required
              minLength={5}
              value={resReason}
              onChange={(e) => setResReason(e.target.value)}
              placeholder="Reason for reschedule request (min 5 chars)..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setRescheduleTargetId(null)}
                className="px-3 py-1.5 text-xs text-slate-600 cursor-pointer"
              >
                Dismiss
              </button>
              <button
                type="submit"
                disabled={busyId === s.id}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer"
                style={{ backgroundColor: "var(--brand-accent)" }}
              >
                Submit for HOD Approval
              </button>
            </div>
          </form>
        ) : null}
      </div>
    );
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

      {offerings.length > 0 && venues.length > 0 ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Start Ad-Hoc / Unscheduled Session Now
              </h2>
              <p className="text-xs text-slate-500">
                Opens an instant live QR attendance session outside your scheduled slot (automatically flagged for HOD review).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAdhocOpen((v) => !v)}
              className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white cursor-pointer"
              style={{ backgroundColor: "var(--brand-accent)" }}
            >
              {adhocOpen ? "Cancel" : "+ Start Live Session Now"}
            </button>
          </div>

          {adhocOpen ? (
            <form onSubmit={handleStartAdhoc} className="pt-3 border-t border-slate-100 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  required
                  value={adhocOfferingId}
                  onChange={(e) => setAdhocOfferingId(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
                >
                  {offerings.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.course_code} — {o.course_title}
                    </option>
                  ))}
                </select>
                <select
                  required
                  value={adhocVenueId}
                  onChange={(e) => setAdhocVenueId(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
                >
                  {venues.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.building})
                    </option>
                  ))}
                </select>
                <select
                  value={adhocDuration}
                  onChange={(e) => setAdhocDuration(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
                >
                  <option value="60">60 minutes</option>
                  <option value="90">90 minutes</option>
                  <option value="120">120 minutes</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  value={adhocNote}
                  onChange={(e) => setAdhocNote(e.target.value)}
                  placeholder="Optional reason/topic (e.g. Makeup lecture / Live pilot demo)"
                  className="flex-1 min-w-52 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={busyId === "adhoc"}
                  className="min-h-10 px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: "var(--brand-primary)" }}
                >
                  {busyId === "adhoc" ? "Opening..." : "Open Session & Enable QR"}
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-base font-bold text-slate-900">
          Today&rsquo;s Sessions ({todayDate})
        </h2>
        {todaysSessions.length === 0 ? (
          <div className="rounded-2xl bg-white border border-slate-200 p-5 text-sm text-slate-500">
            No classes scheduled for you today ({todayDate}).
          </div>
        ) : (
          todaysSessions.map(renderSessionCard)
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-bold text-slate-900">
          Other Generated Sessions ({upcomingSessions.length})
        </h2>
        {upcomingSessions.length === 0 ? (
          <div className="rounded-2xl bg-white border border-slate-200 p-5 text-sm text-slate-500">
            No upcoming generated sessions yet. An Admin can generate sessions from the timetable on
            the Admin Portal.
          </div>
        ) : (
          upcomingSessions.map(renderSessionCard)
        )}
      </section>
    </div>
  );
}
