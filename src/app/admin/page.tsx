import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { getFacultyRollup } from "@/lib/academics/queries";
import { evaluatePilotReadiness } from "@/lib/ops/readiness";
import { AdminNav } from "@/components/admin/AdminNav";
import { PortalImportPanel } from "@/components/admin/PortalImportPanel";
import { PilotReadinessCard } from "@/components/admin/PilotReadinessCard";

export const dynamic = "force-dynamic";

export default async function AdminHomePage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/admin");
  if (user.role !== "admin") redirect("/");

  const [countsRes, faculties, readinessReport] = await Promise.all([
    db.query<{
      students: number;
      courses: number;
      offerings: number;
      registrations: number;
      venues: number;
      slots: number;
    }>(`
      SELECT
        (SELECT COUNT(*)::int FROM users WHERE role = 'student') AS students,
        (SELECT COUNT(*)::int FROM courses) AS courses,
        (SELECT COUNT(*)::int FROM course_offerings) AS offerings,
        (SELECT COUNT(*)::int FROM registrations WHERE status = 'registered') AS registrations,
        (SELECT COUNT(*)::int FROM venues) AS venues,
        (SELECT COUNT(*)::int FROM timetable_slots) AS slots
    `),
    getFacultyRollup(db),
    evaluatePilotReadiness(db),
  ]);

  const counts = countsRes.rows[0] ?? {
    students: 0,
    courses: 0,
    offerings: 0,
    registrations: 0,
    venues: 0,
    slots: 0,
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <AdminNav branding={branding} activeTab="import" />
      <main className="max-w-5xl w-full mx-auto px-4 py-6 flex-1 space-y-6">
        <PilotReadinessCard initialReport={readinessReport} />
        <PortalImportPanel
          csrfToken={csrfToken}
          initialCounts={counts}
          initialFaculties={faculties}
        />
      </main>
    </div>
  );
}
