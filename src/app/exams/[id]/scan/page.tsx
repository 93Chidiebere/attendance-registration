import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { getExamAttendanceRegister } from "@/lib/exams/service";
import { ExaminerScanner } from "@/components/exams/ExaminerScanner";

export const dynamic = "force-dynamic";

interface ExamScanPageProps {
  params: Promise<{ id: string }>;
}

export default async function ExamScanPage({ params }: ExamScanPageProps) {
  const { id } = await params;
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect(`/api/auth/login?returnTo=/exams/${id}/scan`);
  if (!["lecturer", "hod", "admin"].includes(user.role)) redirect("/");

  let register;
  try {
    register = await getExamAttendanceRegister(db, {
      examSessionId: id,
      actor: user,
    });
  } catch {
    redirect("/exams");
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={100}
              height={32}
              className="h-8 w-auto rounded bg-[#12416C] object-contain shrink-0"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">
                Exam Scanner &middot; {register.examSession.course_code}
              </p>
              <p className="text-xs opacity-80 truncate">
                {register.examSession.venue_name} &middot; {user.name}
              </p>
            </div>
          </div>

          <Link
            href="/exams"
            className="min-h-10 px-3 py-2 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 inline-flex items-center shrink-0"
          >
            &larr; Exams
          </Link>
        </div>
      </header>

      <main className="max-w-3xl w-full mx-auto px-4 py-5 flex-1">
        <ExaminerScanner
          examSessionId={register.examSession.id}
          courseCode={register.examSession.course_code}
          courseTitle={register.examSession.course_title}
          venueName={register.examSession.venue_name}
          examDate={register.examSession.exam_date}
          timezone={branding.timezone}
          csrfToken={csrfToken}
          initialCounts={register.counts}
          initialRecords={register.records}
        />
      </main>
    </div>
  );
}
