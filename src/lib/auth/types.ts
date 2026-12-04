export const USER_ROLES = [
  "student",
  "lecturer",
  "course_rep",
  "hod",
  "admin",
  "auditor",
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface AuthIdentity {
  portalRef: string;
  matricOrStaffNo: string;
  email: string;
  name: string;
  role: UserRole;
  level?: number | null;
}

export interface AuthenticatedUser {
  id: string;
  matricOrStaffNo: string;
  email: string;
  name: string;
  role: UserRole;
  status: "active" | "inactive" | "suspended";
  level: number | null;
  portalRef: string | null;
}

/**
 * Auth adapter boundary (Section 14):
 * Mock SSO in development; swappable for OIDC or SAML in production.
 */
export interface AuthAdapter {
  readonly providerName: string;
  buildLoginRedirectUrl(params: { returnTo: string; appUrl: string }): string;
  resolveCallback(searchParams: URLSearchParams): Promise<{
    identity: AuthIdentity;
    returnTo: string;
  }>;
}
