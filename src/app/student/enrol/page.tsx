import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { getStudentFaceStatus } from "@/lib/face/service";
import { FaceEnrolmentFlow } from "@/components/student/FaceEnrolmentFlow";

export const dynamic = "force-dynamic";

export default async function StudentEnrolPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/student/enrol");
  if (user.role !== "student" && user.role !== "course_rep") redirect("/");

  const initialStatus = await getStudentFaceStatus(db, user.id);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
        <div className="max-w-xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={100}
              height={32}
              className="h-8 w-auto rounded bg-[#12416C] object-contain"
            />
            <span className="text-sm font-semibold">Face Enrolment &amp; Consent</span>
          </div>
          <Link
            href="/"
            className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 inline-flex items-center"
          >
            &larr; Home
          </Link>
        </div>
      </header>

      <main className="max-w-xl w-full mx-auto px-4 py-6 flex-1">
        <FaceEnrolmentFlow
          csrfToken={csrfToken}
          initialStatus={initialStatus}
          institutionName={branding.name}
        />
      </main>
    </div>
  );
}
