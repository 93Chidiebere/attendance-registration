import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import {
  getAggregatedLecturerAbsentEvidence,
  listDisputes,
  listManualOverrides,
} from "@/lib/governance/service";
import { HodOversightPanel } from "@/components/hod/HodOversightPanel";

export const dynamic = "force-dynamic";

export default async function HodOversightPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/hod/oversight");
  if (!["hod", "admin", "auditor"].includes(user.role)) redirect("/");

  const [overrides, disputes, absentEvidence] = await Promise.all([
    listManualOverrides(db, user),
    listDisputes(db, user),
    getAggregatedLecturerAbsentEvidence(db, user),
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
              <p className="text-sm font-semibold">
                Governance: Overrides, Disputes &amp; Absence Evidence
              </p>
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
        <HodOversightPanel
          csrfToken={csrfToken}
          canDecide={user.role !== "auditor"}
          initialOverrides={overrides as never[]}
          initialDisputes={disputes as never[]}
          absentEvidence={absentEvidence as never[]}
        />
      </main>
    </div>
  );
}
