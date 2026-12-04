import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { DomainError } from "@/lib/sessions/service";
import { QrProjectorDisplay } from "@/components/lecturer/QrProjectorDisplay";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function LecturerQrDisplayPage({ params }: PageProps) {
  const { id } = await params;
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect(`/api/auth/login?returnTo=/lecturer/sessions/${id}/qr`);
  if (!["lecturer", "hod", "admin"].includes(user.role)) redirect("/");

  try {
    const initialSnapshot = await issueSessionQrSnapshot(db, {
      sessionId: id,
      user,
    });

    return (
      <QrProjectorDisplay
        initialSnapshot={initialSnapshot}
        branding={branding}
        csrfToken={csrfToken}
      />
    );
  } catch (err) {
    const message =
      err instanceof DomainError
        ? err.message
        : "Unable to load QR display for this class session.";

    return (
      <main
        className="min-h-screen flex items-center justify-center p-6 text-white"
        style={{ backgroundColor: "var(--brand-secondary)" }}
      >
        <div className="max-w-md w-full rounded-2xl bg-white text-slate-900 p-6 shadow-xl text-center space-y-4">
          <h1 className="text-lg font-bold">QR Display Unavailable</h1>
          <p className="text-sm text-slate-600">{message}</p>
          <Link
            href="/lecturer"
            className="inline-flex items-center justify-center w-full min-h-11 rounded-xl text-sm font-semibold text-white"
            style={{ backgroundColor: "var(--brand-primary)" }}
          >
            Return to Lecturer Workspace
          </Link>
        </div>
      </main>
    );
  }
}
