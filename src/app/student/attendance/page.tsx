import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { getStudentAttendanceOverview } from "@/lib/attendance/service";

export const dynamic = "force-dynamic";

export default async function StudentAttendancePage() {
  const branding = getInstitutionBranding();
  const { user, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/student/attendance");
  if (user.role !== "student" && user.role !== "course_rep") redirect("/");

  const overview = await getStudentAttendanceOverview(db, user.id);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
        <div className="max-w-4xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={110}
              height={34}
              className="h-9 w-auto rounded bg-[#12416C] object-contain"
            />
            <div>
              <p className="text-sm font-semibold">My Course Attendance</p>
              <p className="text-xs opacity-80">
                {user.name} &middot; {user.matricOrStaffNo}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/scan"
              className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-bold text-slate-950 inline-flex items-center"
              style={{ backgroundColor: "var(--brand-gold)" }}
            >
              Scan QR
            </Link>
            <Link
              href="/"
              className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 inline-flex items-center"
            >
              &larr; Home
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl w-full mx-auto px-4 py-6 space-y-4 flex-1">
        <div className="rounded-2xl bg-white border border-slate-200 p-4 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
          <span>
            Exam Eligibility Threshold:{" "}
            <strong className="text-slate-900">{overview.eligibilityThresholdPct}%</strong>{" "}
            (cancelled classes are excluded)
          </span>
          <span>
            Late policy:{" "}
            <strong className="text-slate-900">
              {overview.lateCountsFully ? "Counts fully" : "Excluded from present count"}
            </strong>
          </span>
        </div>

        {overview.courses.length === 0 ? (
          <div className="rounded-2xl bg-white border border-slate-200 p-6 text-sm text-slate-500">
            No registered courses found for your account yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {overview.courses.map((c) => (
              <div
                key={c.offeringId}
                className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-900">
                        {c.courseCode} ({c.section})
                      </span>
                      {c.registrationType !== "normal" ? (
                        <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                          {c.registrationType}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm text-slate-700 mt-0.5">{c.courseTitle}</p>
                  </div>
                  <span
                    className={`text-xs font-bold px-2.5 py-1 rounded-full shrink-0 ${
                      c.eligible
                        ? "bg-emerald-100 text-emerald-900"
                        : "bg-rose-100 text-rose-900"
                    }`}
                  >
                    {c.heldSessions === 0 ? "No classes yet" : `${c.attendancePct}%`}
                  </span>
                </div>

                <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full"
                    style={{
                      width: `${Math.min(100, c.attendancePct)}%`,
                      backgroundColor: c.eligible ? "var(--brand-accent)" : "var(--brand-alert)",
                    }}
                  />
                </div>

                <div className="flex flex-wrap gap-3 text-xs text-slate-600">
                  <span>Held: <strong>{c.heldSessions}</strong></span>
                  <span>Present: <strong className="text-emerald-700">{c.presentCount}</strong></span>
                  <span>Late: <strong className="text-amber-700">{c.lateCount}</strong></span>
                  {c.cancelledSessions > 0 ? (
                    <span>Cancelled: <strong>{c.cancelledSessions}</strong></span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
