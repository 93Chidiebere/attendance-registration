import { NextRequest, NextResponse } from "next/server";
import { getAuthAdapter } from "@/lib/auth/mock-sso";
import { sanitizeReturnTo } from "@/lib/auth/csrf";
import { getEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const env = getEnv();
  const returnTo = sanitizeReturnTo(req.nextUrl.searchParams.get("returnTo"));
  const adapter = getAuthAdapter();
  const redirectUrl = adapter.buildLoginRedirectUrl({
    returnTo,
    appUrl: req.nextUrl.origin || env.APP_URL,
  });

  return NextResponse.redirect(redirectUrl, { status: 302 });
}
