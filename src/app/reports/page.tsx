import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import {
  getLecturerAccountabilityReport,
  getStudentEligibilityReport,
  queryAuditLog,
} from "@/lib/reports/service";
import { getOperationalMetrics } from "@/lib/observability/metrics";
import { ReportsDashboard } from "@/components/reports/ReportsDashboard";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/reports");
  if (!["lecturer", "hod", "admin", "auditor"].includes(user.role)) redirect("/");

  const canViewAuditLog = user.role === "admin" || user.role === "auditor";
  const [eligibility, accountability, auditEntries, operationalMetrics] = await Promise.all([
    getStudentEligibilityReport(db, user),
    getLecturerAccountabilityReport(db, user),
    canViewAuditLog ? queryAuditLog(db, user, { limit: 50 }) : Promise.resolve([]),
    canViewAuditLog ? getOperationalMetrics(db) : Promise.resolve(null),
  ]);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={110}
              height={34}
              className="h-9 w-auto rounded bg-[#12416C] object-contain"
            />
            <div>
              <p className="text-sm font-semibold">Attendance Analytics &amp; CSV Reports</p>
              <p className="text-xs opacity-80">{user.name}</p>
            </div>
          </div>

          <Link
            href="/"
            className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 inline-flex items-center"
          >
            &larr; Dashboard
          </Link>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto px-4 py-6 flex-1">
        <ReportsDashboard
          csrfToken={csrfToken}
          timezone={branding.timezone}
          canRunEarlyWarning={user.role === "hod" || user.role === "admin"}
          canViewAuditLog={canViewAuditLog}
          eligibilityThresholdPct={eligibility.eligibilityThresholdPct}
          earlyWarningThresholdPct={eligibility.earlyWarningThresholdPct}
          eligibilityRows={eligibility.rows}
          accountabilityRows={accountability}
          auditEntries={auditEntries as never[]}
          initialMetrics={operationalMetrics}
        />
      </main>
    </div>
  );
}
