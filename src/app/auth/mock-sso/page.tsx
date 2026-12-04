import Image from "next/image";
import Link from "next/link";
import { getInstitutionBranding } from "@/lib/env";
import { createMockSsoState, MOCK_SSO_IDENTITIES } from "@/lib/auth/mock-sso";

export const dynamic = "force-dynamic";

interface MockSsoPageProps {
  searchParams: Promise<{ state?: string; returnTo?: string }>;
}

export default async function MockSsoPage({ searchParams }: MockSsoPageProps) {
  const params = await searchParams;
  const branding = getInstitutionBranding();
  const state = params.state ?? createMockSsoState(params.returnTo ?? "/");

  return (
    <main className="min-h-screen bg-slate-100 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-xl rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        <div
          className="px-6 py-5 text-white flex items-center gap-4"
          style={{ backgroundColor: "var(--brand-primary)" }}
        >
          <Image
            src={branding.logoPath}
            alt={branding.name}
            width={160}
            height={48}
            className="h-12 w-auto rounded bg-[#12416C] object-contain"
          />
          <div>
            <p className="text-xs uppercase tracking-wider opacity-85">
              Development Mock SSO Provider
            </p>
            <h1 className="text-lg font-bold">{branding.name} Portal Sign-In</h1>
          </div>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-sm text-slate-600">
            Select a sample campus identity to sign in through the mock portal adapter. In
            production, this screen is replaced by {branding.name}&rsquo;s OIDC/SAML portal.
          </p>

          <div className="space-y-2.5">
            {MOCK_SSO_IDENTITIES.map((identity) => {
              const callbackHref = `/api/auth/callback?state=${encodeURIComponent(state)}&identity=${encodeURIComponent(identity.portalRef)}`;
              return (
                <Link
                  key={identity.portalRef}
                  href={callbackHref}
                  className="flex items-center justify-between gap-3 w-full min-h-14 rounded-xl border border-slate-200 px-4 py-3 hover:border-sky-600 hover:bg-sky-50/50 transition"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">{identity.name}</p>
                    <p className="text-xs text-slate-500 font-mono truncate">
                      {identity.matricOrStaffNo} &middot; {identity.email}
                    </p>
                  </div>
                  <span
                    className="text-xs font-semibold uppercase px-2.5 py-1 rounded-full text-white shrink-0"
                    style={{ backgroundColor: "var(--brand-primary)" }}
                  >
                    {identity.role}
                  </span>
                </Link>
              );
            })}
          </div>

          <div className="pt-2 text-center">
            <Link href="/" className="text-xs text-slate-500 hover:text-slate-800 underline">
              Cancel and return to home
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
