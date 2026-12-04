"use client";

import { useState } from "react";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface SlotItem {
  id: string;
  offering_id: string;
  course_code: string;
  course_title: string;
  section: string;
  venue_name: string;
  lecturer_name: string;
  weekday: number;
  start_time: string;
  end_time: string;
  valid_from: string;
  valid_to: string;
}

interface OptionItem {
  id: string;
  label: string;
}

interface TimetableManagerProps {
  csrfToken: string;
  initialSlots: SlotItem[];
  offerings: OptionItem[];
  venues: OptionItem[];
  lecturers: OptionItem[];
}

export function TimetableManager({
  csrfToken,
  initialSlots,
  offerings,
  venues,
  lecturers,
}: TimetableManagerProps) {
  const [slots, setSlots] = useState<SlotItem[]>(initialSlots);
  const [offeringId, setOfferingId] = useState(offerings[0]?.id ?? "");
  const [venueId, setVenueId] = useState(venues[0]?.id ?? "");
  const [lecturerId, setLecturerId] = useState(lecturers[0]?.id ?? "");
  const [weekday, setWeekday] = useState("1");
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("11:00");
  const [validFrom, setValidFrom] = useState("2026-09-01");
  const [validTo, setValidTo] = useState("2027-02-28");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/slots", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({
          offering_id: offeringId,
          venue_id: venueId,
          lecturer_id: lecturerId,
          weekday: Number(weekday),
          start_time: startTime,
          end_time: endTime,
          valid_from: validFrom,
          valid_to: validTo,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to create slot");
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create slot");
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(`/api/slots/${id}`, {
      method: "DELETE",
      headers: { "x-csrf-token": csrfToken },
      credentials: "same-origin",
    });
    const body = await res.json();
    if (!res.ok) {
      setError(body?.error?.message ?? "Could not delete slot");
      return;
    }
    setSlots((prev) => prev.filter((s) => s.id !== id));
  }

  return (
    <div className="space-y-6">
      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      ) : null}

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">Schedule Recurring Timetable Slot</h2>
        {offerings.length === 0 || venues.length === 0 || lecturers.length === 0 ? (
          <p className="mt-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            Import the pilot dataset (or create courses, offerings, lecturers, and venues) before
            adding timetable slots.
          </p>
        ) : (
          <form onSubmit={handleCreate} className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="text-xs font-medium text-slate-700 sm:col-span-2">
              Course Offering *
              <select
                required
                value={offeringId}
                onChange={(e) => setOfferingId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {offerings.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              Venue *
              <select
                required
                value={venueId}
                onChange={(e) => setVenueId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              Lecturer *
              <select
                required
                value={lecturerId}
                onChange={(e) => setLecturerId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {lecturers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              Weekday *
              <select
                value={weekday}
                onChange={(e) => setWeekday(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {WEEKDAYS.map((day, i) => (
                  <option key={day} value={i}>
                    {day}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              Start Time *
              <input
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              End Time *
              <input
                type="time"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs font-medium text-slate-700">
                From
                <input
                  type="date"
                  required
                  value={validFrom}
                  onChange={(e) => setValidFrom(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-xs"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                To
                <input
                  type="date"
                  required
                  value={validTo}
                  onChange={(e) => setValidTo(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-xs"
                />
              </label>
            </div>
            <div className="sm:col-span-2 lg:col-span-4 flex justify-end pt-1">
              <button
                type="submit"
                disabled={busy}
                className="min-h-11 px-5 py-2.5 rounded-xl text-sm font-semibold text-white cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: "var(--brand-primary)" }}
              >
                {busy ? "Scheduling..." : "Add Timetable Slot"}
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">
          Master Timetable ({slots.length} slots)
        </h2>
        {slots.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No timetable slots scheduled yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-4">Day &amp; Time</th>
                  <th className="py-2 pr-4">Course</th>
                  <th className="py-2 pr-4">Venue</th>
                  <th className="py-2 pr-4">Lecturer</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {slots.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2.5 pr-4 whitespace-nowrap">
                      <span className="font-semibold text-slate-900">
                        {WEEKDAYS[s.weekday] ?? s.weekday}
                      </span>{" "}
                      <span className="font-mono text-xs text-slate-600">
                        {s.start_time.slice(0, 5)}&ndash;{s.end_time.slice(0, 5)}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4">
                      <span className="font-mono font-semibold text-slate-900">
                        {s.course_code}
                      </span>{" "}
                      <span className="text-slate-600">({s.section})</span>
                    </td>
                    <td className="py-2.5 pr-4 text-slate-700">{s.venue_name}</td>
                    <td className="py-2.5 pr-4 text-slate-700">{s.lecturer_name}</td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleDelete(s.id)}
                        className="text-xs font-semibold text-rose-700 hover:underline cursor-pointer"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
