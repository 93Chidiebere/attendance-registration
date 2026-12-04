"use client";

import { useState } from "react";
import type { PortalImportSummary } from "@/lib/portal/importer";

interface FacultyRollupItem {
  facultyId: string;
  facultyCode: string;
  facultyName: string;
  departmentCount: number;
  studentCount: number;
  courseCount: number;
  offeringCount: number;
}

interface PortalImportPanelProps {
  csrfToken: string;
  initialCounts: {
    students: number;
    courses: number;
    offerings: number;
    registrations: number;
    venues: number;
    slots: number;
  };
  initialFaculties: FacultyRollupItem[];
}

export function PortalImportPanel({
  csrfToken,
  initialCounts,
  initialFaculties,
}: PortalImportPanelProps) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<PortalImportSummary | null>(null);

  const [studentsCsv, setStudentsCsv] = useState("");
  const [coursesCsv, setCoursesCsv] = useState("");
  const [offeringsCsv, setOfferingsCsv] = useState("");
  const [registrationsCsv, setRegistrationsCsv] = useState("");

  const todayIso = new Date().toISOString().slice(0, 10);
  const nextWeekIso = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const [genFrom, setGenFrom] = useState(todayIso);
  const [genTo, setGenTo] = useState(nextWeekIso);

  async function runGenerateSessions() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/sessions/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ fromDate: genFrom, toDate: genTo }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Generation failed");
      setMessage(
        `Generated ${body.createdCount} new class session(s) (${body.skippedCount} already existed).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate sessions");
    } finally {
      setBusy(false);
    }
  }

  async function runSweepNow() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/sessions/sweep", {
        method: "POST",
        headers: { "x-csrf-token": csrfToken },
        credentials: "same-origin",
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Sweep failed");
      setMessage(
        `Sweep completed: ${body.markedMissedCount} missed session(s) detected, ${body.autoClosedCount} overdue session(s) auto-closed.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run sweep");
    } finally {
      setBusy(false);
    }
  }

  async function runPilotSeed() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/import/portal", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({ mode: "pilot_seed" }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Import failed");
      setLastSummary(body.summary);
      setMessage("Trinity University pilot dataset imported cleanly. Reloading counts...");
      setTimeout(() => window.location.reload(), 800);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import pilot dataset");
    } finally {
      setBusy(false);
    }
  }

  async function runCustomCsvImport(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/import/portal", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({
          mode: "csv",
          studentsCsv: studentsCsv.trim() || undefined,
          coursesCsv: coursesCsv.trim() || undefined,
          offeringsCsv: offeringsCsv.trim() || undefined,
          registrationsCsv: registrationsCsv.trim() || undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "CSV import failed");
      setLastSummary(body.summary);
      setMessage("Custom CSV import completed successfully.");
      setTimeout(() => window.location.reload(), 800);
    } catch (err) {
      setError(err instanceof Error ? err.message : "CSV import failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: "Students", value: initialCounts.students },
          { label: "Courses", value: initialCounts.courses },
          { label: "Offerings", value: initialCounts.offerings },
          { label: "Registrations", value: initialCounts.registrations },
          { label: "Venues", value: initialCounts.venues },
          { label: "Timetable Slots", value: initialCounts.slots },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-xl bg-white border border-slate-200 p-4 shadow-xs"
          >
            <p className="text-xs text-slate-500">{stat.label}</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{stat.value}</p>
          </div>
        ))}
      </section>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      ) : null}

      {message ? (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      ) : null}

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Mock Portal Sync (Trinity University Pilot Dataset)
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Imports 220 students across 5 departments (CSC, MCB, BUS, ACC, MCM), GST general
            courses, carryover registrations, venues, and timetable slots via{" "}
            <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">
              CsvPortalAdapter
            </code>
            . Idempotent on repeat runs.
          </p>
        </div>
        <button
          type="button"
          onClick={runPilotSeed}
          disabled={busy}
          className="min-h-11 px-5 py-2.5 rounded-xl text-sm font-semibold text-white shadow-xs transition hover:brightness-110 disabled:opacity-60 cursor-pointer"
          style={{ backgroundColor: "var(--brand-primary)" }}
        >
          {busy ? "Importing..." : "Import Pilot Dataset"}
        </button>
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Class Session Lifecycle Operations
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Generate scheduled class sessions from recurring timetable slots or trigger the
              missed-session &amp; auto-close sweep.
            </p>
          </div>
          <button
            type="button"
            onClick={runSweepNow}
            disabled={busy}
            className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-slate-900 bg-amber-100 hover:bg-amber-200 cursor-pointer disabled:opacity-60"
          >
            Run Missed / Auto-Close Sweep
          </button>
        </div>

        <div className="flex flex-wrap items-end gap-3 pt-1">
          <label className="text-xs font-medium text-slate-700">
            From Date
            <input
              type="date"
              value={genFrom}
              onChange={(e) => setGenFrom(e.target.value)}
              className="mt-1 block rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            To Date
            <input
              type="date"
              value={genTo}
              onChange={(e) => setGenTo(e.target.value)}
              className="mt-1 block rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </label>
          <button
            type="button"
            onClick={runGenerateSessions}
            disabled={busy}
            className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
            style={{ backgroundColor: "var(--brand-accent)" }}
          >
            Generate Sessions from Timetable
          </button>
        </div>
      </section>

      {lastSummary ? (
        <section className="rounded-2xl bg-slate-900 text-slate-100 p-4 text-xs font-mono overflow-x-auto">
          <pre>{JSON.stringify(lastSummary, null, 2)}</pre>
        </section>
      ) : null}

      {initialFaculties.length > 0 ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">Faculty Rollup (Derived Query)</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-4">Faculty</th>
                  <th className="py-2 pr-4">Departments</th>
                  <th className="py-2 pr-4">Students</th>
                  <th className="py-2 pr-4">Courses</th>
                  <th className="py-2">Offerings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {initialFaculties.map((f) => (
                  <tr key={f.facultyId}>
                    <td className="py-2.5 pr-4 font-medium text-slate-900">
                      {f.facultyName}{" "}
                      <span className="text-xs font-mono text-slate-500">({f.facultyCode})</span>
                    </td>
                    <td className="py-2.5 pr-4">{f.departmentCount}</td>
                    <td className="py-2.5 pr-4">{f.studentCount}</td>
                    <td className="py-2.5 pr-4">{f.courseCount}</td>
                    <td className="py-2.5">{f.offeringCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">Custom CSV Import</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Paste CSV content for any subset of tables to sync incremental portal exports.
        </p>
        <form onSubmit={runCustomCsvImport} className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block text-xs font-medium text-slate-700">
            Students CSV (matric_no, email, name, department_code, level...)
            <textarea
              rows={4}
              value={studentsCsv}
              onChange={(e) => setStudentsCsv(e.target.value)}
              placeholder="matric_no,email,name,faculty_code,faculty_name,department_code,department_name,level"
              className="mt-1 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Courses CSV (code, title, units, level, department_code, is_general)
            <textarea
              rows={4}
              value={coursesCsv}
              onChange={(e) => setCoursesCsv(e.target.value)}
              placeholder="code,title,units,level,faculty_code,faculty_name,department_code,department_name,is_general"
              className="mt-1 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Offerings CSV (course_code, session, semester, section, lecturer_staff_nos)
            <textarea
              rows={4}
              value={offeringsCsv}
              onChange={(e) => setOfferingsCsv(e.target.value)}
              placeholder="course_code,session,semester,section,lecturer_staff_nos"
              className="mt-1 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Registrations CSV (matric_no, course_code, session, semester, section, registration_type)
            <textarea
              rows={4}
              value={registrationsCsv}
              onChange={(e) => setRegistrationsCsv(e.target.value)}
              placeholder="matric_no,course_code,session,semester,section,status,registration_type"
              className="mt-1 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs"
            />
          </label>
          <div className="md:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="min-h-11 px-5 py-2.5 rounded-xl text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-60 cursor-pointer"
              style={{ backgroundColor: "var(--brand-accent)" }}
            >
              {busy ? "Processing..." : "Run CSV Import"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
