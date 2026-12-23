import { cookies } from "next/headers";
import Image from "next/image";
import Link from "next/link";
import { getInstitutionBranding } from "@/lib/env";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth/session";
import { CSRF_COOKIE_NAME } from "@/lib/auth/csrf";
import { findUserById } from "@/lib/auth/users";
import { getDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { getRuntimeConfig } from "@/lib/config/service";
import { listUserNotifications } from "@/lib/notifications/service";
import { DashboardShell } from "@/components/DashboardShell";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const branding = getInstitutionBranding();
  const cookieStore = await cookies();
  const rawSession = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const csrfToken = cookieStore.get(CSRF_COOKIE_NAME)?.value ?? "";
  const claims = rawSession ? verifySessionToken(rawSession) : null;

  if (claims) {
    const db = getDb();
    if (db.driver === "pglite") {
      await runMigrations(db);
    }
    const user = await findUserById(db, claims.sub);

    if (user && user.status === "active") {
      const [runtimeConfig, auditRes, notifications] = await Promise.all([
        getRuntimeConfig(db),
        db.query<{
          id: string;
          action: string;
          entity_type: string;
          at: string;
          ip: string | null;
        }>(
          `SELECT id, action, entity_type, at::text AS at, ip
           FROM audit_log
           WHERE actor_id = $1
           ORDER BY at DESC
           LIMIT 5`,
          [user.id],
        ),
        listUserNotifications(db, user.id, 6),
      ]);

      const serverTimeFormatted = new Intl.DateTimeFormat("en-NG", {
        timeZone: branding.timezone,
        dateStyle: "medium",
        timeStyle: "medium",
      }).format(new Date());

      return (
        <DashboardShell
          user={user}
          branding={branding}
          runtimeConfig={runtimeConfig}
          csrfToken={csrfToken}
          recentAudit={auditRes.rows}
          initialNotifications={notifications}
          serverTimeFormatted={serverTimeFormatted}
        />
      );
    }
  }

  return (
    <main className="min-h-screen flex flex-col">
      <div
        className="relative text-white overflow-hidden"
        style={{ backgroundColor: "var(--brand-primary)" }}
      >
        <div
          className="absolute inset-0 opacity-20 bg-cover bg-center"
          style={{ backgroundImage: `url(${branding.campusImagePath})` }}
          aria-hidden="true"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(135deg, rgba(14,50,84,0.94) 0%, rgba(18,65,108,0.88) 65%, rgba(14,165,183,0.75) 100%)",
          }}
          aria-hidden="true"
        />

        <div className="relative max-w-4xl mx-auto px-4 py-12 sm:py-16 flex flex-col items-center text-center">
          <Image
            src={branding.logoPath}
            alt={`${branding.name} Crest`}
            width={240}
            height={112}
            priority
            className="h-24 sm:h-28 w-auto rounded-xl shadow-md mb-6 bg-[#12416C] p-1"
          />
          <p
            className="text-xs font-semibold uppercase tracking-[0.2em]"
            style={{ color: "var(--brand-gold)" }}
          >
            {branding.campus} &middot; {branding.motto}
          </p>
          <h1 className="mt-3 text-3xl sm:text-4xl font-bold tracking-tight">
            {branding.name} Attendance Portal
          </h1>
          <p className="mt-3 max-w-xl text-sm sm:text-base text-slate-100 leading-relaxed">
            Fast, verified classroom attendance for students, lecturers, and Heads of Department —
            designed for campus smartphones with zero biometric hardware.
          </p>

          <div className="mt-8 w-full max-w-sm">
            <Link
              href="/api/auth/login?returnTo=/"
              className="flex items-center justify-center w-full min-h-12 px-6 py-3.5 rounded-xl text-base font-semibold text-slate-950 shadow-lg transition hover:brightness-105 active:scale-[0.99]"
              style={{ backgroundColor: "var(--brand-gold)" }}
            >
              Sign in with University Portal (SSO)
            </Link>
            <p className="mt-3 text-xs text-slate-200/90">
              Your matric or staff number is verified directly from your university portal login.
              Sign out when using a shared phone.
            </p>
          </div>
        </div>
      </div>

      <section className="max-w-4xl w-full mx-auto px-4 py-10 grid grid-cols-1 sm:grid-cols-3 gap-4 flex-1">
        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
          <p className="text-xs font-bold uppercase tracking-wide text-sky-800">Students</p>
          <h2 className="mt-1 text-base font-semibold text-slate-900">One-Scan Check-In</h2>
          <p className="mt-2 text-sm text-slate-600">
            Scan the live classroom code once on arrival, verify your identity, and track your
            course attendance percentage toward exam eligibility.
          </p>
        </div>

        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
          <p className="text-xs font-bold uppercase tracking-wide text-teal-700">Lecturers</p>
          <h2 className="mt-1 text-base font-semibold text-slate-900">Instant Digital Register</h2>
          <p className="mt-2 text-sm text-slate-600">
            Open scheduled sessions in one tap, display rotating anti-share codes on the projector
            or desk tablet, and monitor live headcounts without wasting lecture time.
          </p>
        </div>

        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
          <p className="text-xs font-bold uppercase tracking-wide text-rose-700">
            HOD &amp; Registrar
          </p>
          <h2 className="mt-1 text-base font-semibold text-slate-900">Auditable Oversight</h2>
          <p className="mt-2 text-sm text-slate-600">
            Review reschedule requests, missed lectures, flagged scans, and immutable audit trails
            in one place.
          </p>
        </div>
      </section>

      <footer className="border-t border-slate-200 bg-white py-4 px-4 text-center text-xs text-slate-500">
        {branding.name} ({branding.campus}) &middot; Support: {branding.supportEmail}
      </footer>
    </main>
  );
}
