import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { toInstitutionWallClock } from "@/lib/sessions/state-machine";
import { listExamSessionsForUser } from "@/lib/exams/service";
import { ExamsListPanel } from "@/components/exams/ExamsListPanel";

export const dynamic = "force-dynamic";

export default async function ExamsPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/exams");
  if (!["lecturer", "hod", "admin", "auditor"].includes(user.role)) redirect("/");

  const todayDate = toInstitutionWallClock(new Date(), branding.timezone).dateStr;

  const [exams, venuesRes, offeringsRes] = await Promise.all([
    listExamSessionsForUser(db, user),
    db.query<{ id: string; name: string; building: string }>(
      `SELECT id, name, building FROM venues ORDER BY name ASC`,
    ),
    user.role === "admin" || user.role === "auditor"
      ? db.query<{ id: string; course_code: string; course_title: string; section: string }>(
          `SELECT co.id, c.code AS course_code, c.title AS course_title, co.section
             FROM course_offerings co
             JOIN courses c ON c.id = co.course_id
            ORDER BY c.code ASC`,
        )
      : user.role === "hod"
        ? db.query<{ id: string; course_code: string; course_title: string; section: string }>(
            `SELECT DISTINCT co.id, c.code AS course_code, c.title AS course_title, co.section
               FROM course_offerings co
               JOIN courses c ON c.id = co.course_id
               LEFT JOIN offering_lecturers ol ON ol.offering_id = co.id
              WHERE ol.lecturer_id = $1
                 OR c.department_id IN (
                   SELECT scope_id FROM roles_assignments
                    WHERE user_id = $1 AND role = 'hod' AND scope_type = 'department'
                 )
                 OR c.department_id = (SELECT department_id FROM users WHERE id = $1)
              ORDER BY c.code ASC`,
            [user.id],
          )
        : db.query<{ id: string; course_code: string; course_title: string; section: string }>(
            `SELECT co.id, c.code AS course_code, c.title AS course_title, co.section
               FROM course_offerings co
               JOIN courses c ON c.id = co.course_id
               JOIN offering_lecturers ol ON ol.offering_id = co.id
              WHERE ol.lecturer_id = $1
              ORDER BY c.code ASC`,
            [user.id],
          ),
  ]);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={110}
              height={34}
              className="h-9 w-auto rounded bg-[#12416C] object-contain"
            />
            <div>
              <p className="text-sm font-semibold">Examination Attendance &amp; Invigilation</p>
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

      <main className="max-w-5xl w-full mx-auto px-4 py-6 flex-1">
        <ExamsListPanel
          csrfToken={csrfToken}
          todayDate={todayDate}
          canManage={user.role !== "auditor"}
          initialExams={exams}
          offerings={offeringsRes.rows}
          venues={venuesRes.rows}
        />
      </main>
    </div>
  );
}
