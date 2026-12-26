import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { getStudentExamPassProfile } from "@/lib/exams/service";
import { StudentExamPassPanel } from "@/components/student/StudentExamPassPanel";

export const dynamic = "force-dynamic";

export default async function StudentExamPassPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/student/exam-pass");
  if (user.role !== "student" && user.role !== "course_rep") redirect("/");

  const profile = await getStudentExamPassProfile(db, user.id);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header
        className="text-white shadow-sm print:hidden"
        style={{ backgroundColor: "var(--brand-primary)" }}
      >
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={110}
              height={34}
              className="h-9 w-auto rounded bg-[#12416C] object-contain"
            />
            <div>
              <p className="text-sm font-semibold">Student Onboarding &amp; Exam QR Pass</p>
              <p className="text-xs opacity-80">{user.matricOrStaffNo}</p>
            </div>
          </div>
          <Link
            href="/"
            className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 inline-flex items-center"
          >
            &larr; Home
          </Link>
        </div>
      </header>

      <main className="max-w-3xl w-full mx-auto px-4 py-6 flex-1">
        <StudentExamPassPanel
          initialProfile={profile}
          branding={branding}
          csrfToken={csrfToken}
        />
      </main>
    </div>
  );
}
