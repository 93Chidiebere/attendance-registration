import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/auth/server-session";

export const dynamic = "force-dynamic";

interface SessionScanRedirectProps {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ t?: string }>;
}

/**
 * SSO return flow route (Section 6.2 & 8):
 * If opened unauthenticated, sends student through SSO and returns cleanly to /scan.
 */
export default async function SessionScanRedirectPage({
  searchParams,
}: SessionScanRedirectProps) {
  const sp = await searchParams;
  const target = sp.t ? `/scan?t=${encodeURIComponent(sp.t)}` : "/scan";
  const { user } = await getServerSession();

  if (!user) {
    redirect(`/api/auth/login?returnTo=${encodeURIComponent(target)}`);
  }

  redirect(target);
}
