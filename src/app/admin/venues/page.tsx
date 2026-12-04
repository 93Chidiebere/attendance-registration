import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { AdminNav } from "@/components/admin/AdminNav";
import { VenuesManager, type VenueRowItem } from "@/components/admin/VenuesManager";

export const dynamic = "force-dynamic";

export default async function AdminVenuesPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/admin/venues");
  if (user.role !== "admin") redirect("/");

  const res = await db.query<VenueRowItem>(
    `SELECT id, name, building, capacity, lat, lng, tolerance_m, network_cidrs, proximity_policy
       FROM venues
      ORDER BY building ASC, name ASC`,
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <AdminNav branding={branding} activeTab="venues" />
      <main className="max-w-5xl w-full mx-auto px-4 py-6 flex-1">
        <VenuesManager csrfToken={csrfToken} initialVenues={res.rows} />
      </main>
    </div>
  );
}
