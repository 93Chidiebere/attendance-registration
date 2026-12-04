import crypto from "crypto";
import { getEnv } from "@/lib/env";
import { sanitizeReturnTo } from "@/lib/auth/csrf";
import type { AuthAdapter, AuthIdentity } from "@/lib/auth/types";

export const MOCK_SSO_IDENTITIES: readonly AuthIdentity[] = [
  {
    portalRef: "tu-portal-stu-001",
    matricOrStaffNo: "TU/2023/CSC/0042",
    email: "adaeze.okafor@trinityuniversity.edu.ng",
    name: "Adaeze Okafor",
    role: "student",
    level: 300,
  },
  {
    portalRef: "tu-portal-stu-002",
    matricOrStaffNo: "TU/2024/BUS/0118",
    email: "tunde.adeyemi@trinityuniversity.edu.ng",
    name: "Tunde Adeyemi",
    role: "student",
    level: 200,
  },
  {
    portalRef: "tu-portal-lec-001",
    matricOrStaffNo: "TU/STAFF/CSC/014",
    email: "dr.balogun@trinityuniversity.edu.ng",
    name: "Dr. Ibrahim Balogun",
    role: "lecturer",
    level: null,
  },
  {
    portalRef: "tu-portal-hod-001",
    matricOrStaffNo: "TU/STAFF/CSC/002",
    email: "hod.csc@trinityuniversity.edu.ng",
    name: "Prof. Ngozi Eze",
    role: "hod",
    level: null,
  },
  {
    portalRef: "tu-portal-adm-001",
    matricOrStaffNo: "TU/STAFF/REG/001",
    email: "registrar@trinityuniversity.edu.ng",
    name: "Registrar Office (Admin)",
    role: "admin",
    level: null,
  },
  {
    portalRef: "tu-portal-aud-001",
    matricOrStaffNo: "TU/STAFF/AUD/001",
    email: "auditor@trinityuniversity.edu.ng",
    name: "Internal Auditor",
    role: "auditor",
    level: null,
  },
] as const;

function signState(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createMockSsoState(returnTo: string, secret: string = getEnv().SESSION_SECRET): string {
  const safeReturnTo = sanitizeReturnTo(returnTo);
  const data = Buffer.from(
    JSON.stringify({
      returnTo: safeReturnTo,
      exp: Math.floor(Date.now() / 1000) + 300, // 5 min
      nonce: crypto.randomBytes(8).toString("hex"),
    }),
  ).toString("base64url");
  return `${data}.${signState(data, secret)}`;
}

export function verifyMockSsoState(
  state: string,
  secret: string = getEnv().SESSION_SECRET,
): { returnTo: string } | null {
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  if (!data || !sig) return null;

  const expected = signState(data, secret);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as {
      returnTo?: string;
      exp?: number;
    };
    if (!parsed.exp || parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return { returnTo: sanitizeReturnTo(parsed.returnTo) };
  } catch {
    return null;
  }
}

export class MockSsoAdapter implements AuthAdapter {
  public readonly providerName = "mock";

  buildLoginRedirectUrl(params: { returnTo: string; appUrl: string }): string {
    const state = createMockSsoState(params.returnTo);
    const url = new URL("/auth/mock-sso", params.appUrl);
    url.searchParams.set("state", state);
    return url.toString();
  }

  async resolveCallback(searchParams: URLSearchParams): Promise<{
    identity: AuthIdentity;
    returnTo: string;
  }> {
    const state = searchParams.get("state");
    const portalRef = searchParams.get("identity");

    if (!state || !portalRef) {
      throw new Error("Missing mock SSO state or identity parameter");
    }

    const verifiedState = verifyMockSsoState(state);
    if (!verifiedState) {
      throw new Error("Invalid or expired SSO state token");
    }

    const identity = MOCK_SSO_IDENTITIES.find((item) => item.portalRef === portalRef);
    if (!identity) {
      throw new Error("Unknown mock SSO identity");
    }

    return {
      identity,
      returnTo: verifiedState.returnTo,
    };
  }
}

export function getAuthAdapter(): AuthAdapter {
  const env = getEnv();
  if (env.AUTH_PROVIDER === "mock") {
    return new MockSsoAdapter();
  }
  throw new Error(
    `Auth provider "${env.AUTH_PROVIDER}" adapter is not yet configured. Swap in OIDC/SAML adapter before production.`,
  );
}
