import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { getFaceMetricsForAdmin } from "@/lib/face/service";
import { AdminNav } from "@/components/admin/AdminNav";
import { FaceThresholdTool } from "@/components/admin/FaceThresholdTool";

export const dynamic = "force-dynamic";

export default async function AdminFaceThresholdsPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/admin/face-thresholds");
  if (user.role !== "admin") redirect("/");

  const metrics = await getFaceMetricsForAdmin(db);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <AdminNav branding={branding} activeTab="face" />
      <main className="max-w-5xl w-full mx-auto px-4 py-6 flex-1">
        <FaceThresholdTool csrfToken={csrfToken} initialMetrics={metrics} />
      </main>
    </div>
  );
}
