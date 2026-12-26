"use client";

import { useState } from "react";
import Link from "next/link";
import type { ExamSessionSummary, ExamType } from "@/lib/exams/service";

interface OfferingOption {
  id: string;
  course_code: string;
  course_title: string;
  section: string;
}

interface VenueOption {
  id: string;
  name: string;
  building: string;
}

interface ExamsListPanelProps {
  csrfToken: string;
  todayDate: string;
  canManage: boolean;
  initialExams: ExamSessionSummary[];
  offerings: OfferingOption[];
  venues: VenueOption[];
}

const STATE_BADGE: Record<ExamSessionSummary["state"], string> = {
  scheduled: "bg-sky-100 text-sky-900",
  open: "bg-emerald-100 text-emerald-900",
  closed: "bg-slate-200 text-slate-800",
};

const EXAM_TYPE_LABELS: Record<ExamType, string> = {
  mid_semester: "Mid-Semester",
  final: "Final Exam",
  resit: "Resit",
  practical: "Practical",
};

export function ExamsListPanel({
  csrfToken,
  todayDate,
  canManage,
  initialExams,
  offerings,
  venues,
}: ExamsListPanelProps) {
  const [exams, setExams] = useState<ExamSessionSummary[]>(initialExams);
  const [showCreate, setShowCreate] = useState(false);
  const [offeringId, setOfferingId] = useState(offerings[0]?.id ?? "");
  const [venueId, setVenueId] = useState(venues[0]?.id ?? "");
  const [examDate, setExamDate] = useState(todayDate);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("12:00");
  const [examType, setExamType] = useState<ExamType>("final");
  const [openImmediately, setOpenImmediately] = useState(true);
  const [note, setNote] = useState("");

  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleCreateExam(e: React.FormEvent) {
    e.preventDefault();
    if (!offeringId || !venueId) return;
    setBusyId("create");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/exams", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({
          offering_id: offeringId,
          venue_id: venueId,
          exam_date: examDate,
          start_time: startTime,
          end_time: endTime,
          exam_type: examType,
          open_immediately: openImmediately,
          note: note || undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to create exam session.");
      setExams((prev) => [body.exam as ExamSessionSummary, ...prev]);
      setShowCreate(false);
      setNote("");
      setNotice(
        openImmediately
          ? "Exam session created and OPEN for invigilator QR scanning!"
          : "Exam session scheduled.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create exam session.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleStateChange(examId: string, nextState: "open" | "closed") {
    setBusyId(examId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/exams/${examId}/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ state: nextState }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to update exam state.");
      setExams((prev) =>
        prev.map((e) => (e.id === examId ? { ...e, state: nextState } : e)),
      );
      setNotice(
        nextState === "open"
          ? "Exam opened — invigilators can now scan student QR passes."
          : "Exam closed — register locked and ready for CSV export.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update exam state.");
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
      {notice ? (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      ) : null}

      {canManage && offerings.length > 0 && venues.length > 0 ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-base font-bold text-slate-900">Examination Sessions</h1>
              <p className="text-xs text-slate-500">
                Examiners scan students&rsquo; printed ID-card QR passes at the hall door to verify
                passport photos and record official exam attendance.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="min-h-10 px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              {showCreate ? "Cancel" : "+ Create Exam Session"}
            </button>
          </div>

          {showCreate ? (
            <form onSubmit={handleCreateExam} className="pt-3 border-t border-slate-100 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <select
                  required
                  value={offeringId}
                  onChange={(e) => setOfferingId(e.target.value)}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
                >
                  {offerings.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.course_code} ({o.section}) — {o.course_title}
                    </option>
                  ))}
                </select>
                <select
                  required
                  value={venueId}
                  onChange={(e) => setVenueId(e.target.value)}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
                >
                  {venues.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.building})
                    </option>
                  ))}
                </select>
                <select
                  value={examType}
                  onChange={(e) => setExamType(e.target.value as ExamType)}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
                >
                  <option value="final">Final Examination</option>
                  <option value="mid_semester">Mid-Semester Test</option>
                  <option value="practical">Practical / Lab Exam</option>
                  <option value="resit">Resit Examination</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                <input
                  type="date"
                  required
                  value={examDate}
                  onChange={(e) => setExamDate(e.target.value)}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="time"
                  required
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="time"
                  required
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional hall note"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={openImmediately}
                    onChange={(e) => setOpenImmediately(e.target.checked)}
                  />
                  Open immediately for examiner QR scanning
                </label>
                <button
                  type="submit"
                  disabled={busyId === "create"}
                  className="min-h-10 px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: "var(--brand-accent)" }}
                >
                  {busyId === "create" ? "Creating..." : "Create Exam Session"}
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-3">
        {exams.length === 0 ? (
          <div className="rounded-2xl bg-white border border-slate-200 p-6 text-sm text-slate-500 text-center">
            No examination sessions created yet. Click <strong>+ Create Exam Session</strong> above
            to start an exam hall register.
          </div>
        ) : (
          exams.map((exam) => (
            <div
              key={exam.id}
              className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900">
                      {exam.course_code} ({exam.section})
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${STATE_BADGE[exam.state]}`}
                    >
                      {exam.state}
                    </span>
                    <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                      {EXAM_TYPE_LABELS[exam.exam_type]}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-800 mt-0.5">{exam.course_title}</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {exam.exam_date} &middot; {exam.venue_name} ({exam.venue_building})
                  </p>
                </div>

                <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2 text-right">
                  <p className="text-[10px] uppercase text-slate-500">Admitted / Registered</p>
                  <p className="text-base font-bold text-slate-900">
                    {exam.admitted_count} / {exam.registered_count}
                  </p>
                  {exam.denied_count > 0 ? (
                    <p className="text-[11px] text-rose-700">{exam.denied_count} denied</p>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                {exam.state === "open" && canManage ? (
                  <Link
                    href={`/exams/${exam.id}/scan`}
                    className="min-h-10 px-4 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center"
                    style={{ backgroundColor: "var(--brand-primary)" }}
                  >
                    Open Examiner QR Scanner
                  </Link>
                ) : null}

                {exam.state === "scheduled" && canManage ? (
                  <button
                    type="button"
                    disabled={busyId === exam.id}
                    onClick={() => void handleStateChange(exam.id, "open")}
                    className="min-h-10 px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-60"
                    style={{ backgroundColor: "var(--brand-accent)" }}
                  >
                    Open Exam for Scanning
                  </button>
                ) : null}

                {exam.state === "open" && canManage ? (
                  <button
                    type="button"
                    disabled={busyId === exam.id}
                    onClick={() => void handleStateChange(exam.id, "closed")}
                    className="min-h-10 px-3.5 py-2 rounded-xl text-xs font-semibold text-rose-800 bg-rose-50 hover:bg-rose-100 cursor-pointer disabled:opacity-60"
                  >
                    Close Exam
                  </button>
                ) : null}

                <a
                  href={`/api/exams/${exam.id}/register?format=csv`}
                  className="min-h-10 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
                >
                  Export Register CSV
                </a>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
