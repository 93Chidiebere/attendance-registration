import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { StudentScanner } from "@/components/student/StudentScanner";

export const dynamic = "force-dynamic";

interface ScanPageProps {
  searchParams: Promise<{ t?: string }>;
}

export default async function StudentScanPage({ searchParams }: ScanPageProps) {
  const params = await searchParams;
  const branding = getInstitutionBranding();
  const { user, csrfToken } = await getServerSession();

  const returnTo = params.t ? `/scan?t=${encodeURIComponent(params.t)}` : "/scan";
  if (!user) {
    redirect(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  }

  if (user.role !== "student" && user.role !== "course_rep") {
    redirect("/");
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={100}
              height={32}
              className="h-8 w-auto rounded bg-[#12416C] object-contain"
            />
            <span className="text-sm font-semibold">Check-In Scanner</span>
          </div>
          <Link
            href="/"
            className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 inline-flex items-center"
          >
            &larr; Home
          </Link>
        </div>
      </header>

      <main className="max-w-lg w-full mx-auto px-4 py-6 flex-1">
        <StudentScanner
          user={user}
          branding={branding}
          csrfToken={csrfToken}
          initialToken={params.t}
        />
      </main>
    </div>
  );
}
