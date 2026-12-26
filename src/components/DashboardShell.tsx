"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import type { AuthenticatedUser } from "@/lib/auth/types";
import type { InstitutionBranding } from "@/lib/env";
import type { RuntimeConfig } from "@/lib/config/defaults";
import type { NotificationItem } from "@/lib/notifications/service";

interface AuditSummary {
  id: string;
  action: string;
  entity_type: string;
  at: string;
  ip: string | null;
}

interface DashboardShellProps {
  user: AuthenticatedUser;
  branding: InstitutionBranding;
  runtimeConfig: RuntimeConfig;
  csrfToken: string;
  recentAudit: AuditSummary[];
  initialNotifications?: NotificationItem[];
  serverTimeFormatted: string;
}

const ROLE_LABELS: Record<AuthenticatedUser["role"], string> = {
  student: "Student",
  lecturer: "Lecturer",
  course_rep: "Course Representative",
  hod: "Head of Department",
  admin: "Admin / Registrar",
  auditor: "Auditor (Read-Only)",
};

export function DashboardShell({
  user,
  branding,
  runtimeConfig,
  csrfToken,
  recentAudit,
  initialNotifications = [],
  serverTimeFormatted,
}: DashboardShellProps) {
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>(initialNotifications);

  async function markRead(notificationId: string) {
    const res = await fetch(`/api/notifications/${notificationId}/read`, {
      method: "POST",
      headers: { "x-csrf-token": csrfToken },
      credentials: "same-origin",
    });
    if (res.ok) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, read_at: new Date().toISOString() } : n)),
      );
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        headers: {
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "Sign-out failed");
      }
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign out");
      setLoggingOut(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header
        className="text-white shadow-sm"
        style={{ backgroundColor: "var(--brand-primary)" }}
      >
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Image
              src={branding.logoPath}
              alt={`${branding.name} logo`}
              width={132}
              height={40}
              className="h-10 w-auto rounded bg-[#12416C] object-contain shrink-0"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{branding.shortName}</p>
              <p className="text-xs opacity-85 truncate">
                {branding.name} &middot; {branding.campus}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            className="min-h-11 px-4 py-2 rounded-lg text-sm font-semibold bg-white/15 hover:bg-white/25 active:bg-white/30 transition cursor-pointer disabled:opacity-60 shrink-0"
          >
            {loggingOut ? "Signing out..." : "Sign out"}
          </button>
        </div>
      </header>

      <main className="max-w-5xl w-full mx-auto px-4 py-6 space-y-6 flex-1">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {error}
          </div>
        ) : null}

        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span
                className="inline-block text-xs font-semibold uppercase tracking-wide px-2.5 py-1 rounded-full text-white"
                style={{ backgroundColor: "var(--brand-accent)" }}
              >
                {ROLE_LABELS[user.role]}
              </span>
              <h1 className="mt-2 text-2xl font-bold text-slate-900">{user.name}</h1>
              <p className="text-sm text-slate-600 mt-0.5">
                ID: <span className="font-mono font-medium text-slate-800">{user.matricOrStaffNo}</span>
                {user.level ? ` · ${user.level} Level` : ""}
              </p>
              <p className="text-sm text-slate-500">{user.email}</p>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 text-right">
              <p className="text-xs uppercase tracking-wide text-slate-500">
                Authoritative Server Clock ({branding.timezone})
              </p>
              <p className="text-sm font-semibold text-slate-900 mt-1">{serverTimeFormatted}</p>
              <p className="text-xs text-emerald-700 mt-1">Phase 10 Pilot Ready</p>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 flex flex-wrap gap-2.5">
            {user.role === "student" || user.role === "course_rep" ? (
              <>
                <Link
                  href="/scan"
                  className="min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white inline-flex items-center shadow-xs"
                  style={{ backgroundColor: "var(--brand-primary)" }}
                >
                  Scan Classroom QR
                </Link>
                <Link
                  href="/student/enrol"
                  className="min-h-11 px-4 py-2.5 rounded-xl text-sm font-semibold text-white inline-flex items-center"
                  style={{ backgroundColor: "var(--brand-accent)" }}
                >
                  Face Enrolment &amp; Consent
                </Link>
                <Link
                  href="/student/attendance"
                  className="min-h-11 px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
                >
                  My Attendance %
                </Link>
                <Link
                  href="/student/exam-pass"
                  className="min-h-11 px-4 py-2.5 rounded-xl text-sm font-semibold text-amber-950 bg-amber-100 hover:bg-amber-200 inline-flex items-center"
                >
                  Exam QR Pass &amp; Profile
                </Link>
              </>
            ) : null}
            {user.role === "admin" ? (
              <>
                <Link
                  href="/admin"
                  className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-white inline-flex items-center"
                  style={{ backgroundColor: "var(--brand-primary)" }}
                >
                  Portal Import &amp; Sessions
                </Link>
                <Link
                  href="/admin/venues"
                  className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
                >
                  Manage Venues
                </Link>
                <Link
                  href="/admin/timetable"
                  className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
                >
                  Manage Timetable
                </Link>
                <Link
                  href="/admin/face-thresholds"
                  className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
                >
                  Face Enrolments &amp; Calibration
                </Link>
                <Link
                  href="/hod/reschedules"
                  className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
                >
                  Reschedule Queue
                </Link>
              </>
            ) : null}

            {user.role === "lecturer" || user.role === "hod" ? (
              <Link
                href="/lecturer"
                className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-white inline-flex items-center"
                style={{ backgroundColor: "var(--brand-primary)" }}
              >
                My Sessions &amp; Timetable
              </Link>
            ) : null}

            {user.role === "hod" ? (
              <Link
                href="/hod/reschedules"
                className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-white inline-flex items-center"
                style={{ backgroundColor: "var(--brand-accent)" }}
              >
                Department Reschedules &amp; Alerts
              </Link>
            ) : null}

            {["lecturer", "hod", "admin", "auditor"].includes(user.role) ? (
              <Link
                href="/review"
                className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
              >
                Review Queue
              </Link>
            ) : null}

            {["hod", "admin", "auditor"].includes(user.role) ? (
              <Link
                href="/hod/oversight"
                className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
              >
                Overrides, Disputes &amp; Absence Evidence
              </Link>
            ) : null}

            {["lecturer", "hod", "admin", "auditor"].includes(user.role) ? (
              <>
                <Link
                  href="/exams"
                  className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-amber-950 bg-amber-100 hover:bg-amber-200 inline-flex items-center"
                >
                  Examination Attendance
                </Link>
                <Link
                  href="/reports"
                  className="min-h-10 px-4 py-2 rounded-xl text-sm font-semibold text-white inline-flex items-center"
                  style={{ backgroundColor: "var(--brand-accent)" }}
                >
                  Reports &amp; CSV Export
                </Link>
              </>
            ) : null}
          </div>
        </section>

        {notifications.length > 0 ? (
          <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
            <h2 className="text-base font-semibold text-slate-900">
              Notifications ({notifications.filter((n) => !n.read_at).length} unread)
            </h2>
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {notifications.map((n) => (
                <li key={n.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <p className="font-mono text-xs font-semibold text-slate-900">
                      {n.type}
                      {!n.read_at ? (
                        <span className="ml-2 text-[10px] uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">
                          New
                        </span>
                      ) : null}
                    </p>
                    <p className="text-xs text-slate-600">
                      {String(n.payload.courseCode ?? "")}{" "}
                      {n.payload.attendancePct !== undefined
                        ? `· Attendance ${String(n.payload.attendancePct)}%`
                        : ""}
                    </p>
                  </div>
                  {!n.read_at ? (
                    <button
                      type="button"
                      onClick={() => void markRead(n.id)}
                      className="text-xs font-semibold text-sky-800 hover:underline cursor-pointer shrink-0"
                    >
                      Mark read
                    </button>
                  ) : (
                    <span className="text-xs text-slate-400">Read</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
            <h2 className="text-base font-semibold text-slate-900">Active Institution Policy</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Loaded dynamically from configuration (Section 13)
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-lg bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">Eligibility Threshold</dt>
                <dd className="font-semibold text-slate-900 mt-0.5">
                  {runtimeConfig.ELIGIBILITY_THRESHOLD_PCT}%
                </dd>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">On-Time / Scan Window</dt>
                <dd className="font-semibold text-slate-900 mt-0.5">
                  {runtimeConfig.ON_TIME_WINDOW_MIN}m / {runtimeConfig.SCAN_WINDOW_MIN}m
                </dd>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">QR Token TTL</dt>
                <dd className="font-semibold text-slate-900 mt-0.5">
                  {runtimeConfig.TOKEN_TTL_SECONDS}s
                </dd>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">Override Cap / Semester</dt>
                <dd className="font-semibold text-slate-900 mt-0.5">
                  {runtimeConfig.OVERRIDE_CAP_PER_STUDENT_SEMESTER}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
            <h2 className="text-base font-semibold text-slate-900">Recent Audit Trail</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Append-only PostgreSQL log (immutable via DB trigger)
            </p>
            {recentAudit.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">No audit entries yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100 text-sm">
                {recentAudit.map((entry) => (
                  <li key={entry.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs font-semibold text-slate-800">
                        {entry.action}
                      </p>
                      <p className="text-xs text-slate-500">
                        {entry.entity_type} &middot; {entry.ip ?? "local"}
                      </p>
                    </div>
                    <span className="text-xs text-slate-500 shrink-0">
                      {new Intl.DateTimeFormat("en-NG", {
                        timeZone: branding.timezone,
                        dateStyle: "short",
                        timeStyle: "medium",
                      }).format(new Date(entry.at))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white py-4 px-4 text-center text-xs text-slate-500">
        {branding.name} &mdash; &ldquo;{branding.motto}&rdquo; &middot; Support:{" "}
        {branding.supportEmail}
      </footer>
    </div>
  );
}
