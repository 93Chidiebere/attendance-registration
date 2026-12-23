import { NextRequest, NextResponse } from "next/server";
import { getAuthAdapter } from "@/lib/auth/mock-sso";
import { sanitizeReturnTo } from "@/lib/auth/csrf";
import { getPublicOrigin } from "@/lib/request";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const returnTo = sanitizeReturnTo(req.nextUrl.searchParams.get("returnTo"));
  const adapter = getAuthAdapter();
  const redirectUrl = adapter.buildLoginRedirectUrl({
    returnTo,
    appUrl: getPublicOrigin(req),
  });

  return NextResponse.redirect(redirectUrl, { status: 302 });
}
