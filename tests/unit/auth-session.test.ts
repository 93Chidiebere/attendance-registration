import { describe, it, expect } from "vitest";
import { createSessionToken, verifySessionToken } from "@/lib/auth/session";
import { createMockSsoState, verifyMockSsoState } from "@/lib/auth/mock-sso";

const TEST_SECRET = "unit-test-secret-with-more-than-32-characters-abcdef";

describe("auth session tokens", () => {
  const sampleUser = {
    id: "11111111-1111-4111-8111-111111111111",
    matricOrStaffNo: "TU/2023/CSC/0042",
    role: "student" as const,
    name: "Adaeze Okafor",
    email: "adaeze.okafor@trinityuniversity.edu.ng",
  };

  it("signs and verifies a valid session token", () => {
    const now = 1_750_000_000;
    const token = createSessionToken(sampleUser, TEST_SECRET, now);
    const claims = verifySessionToken(token, TEST_SECRET, now + 60);

    expect(claims).not.toBeNull();
    expect(claims?.sub).toBe(sampleUser.id);
    expect(claims?.matricOrStaffNo).toBe(sampleUser.matricOrStaffNo);
    expect(claims?.role).toBe("student");
  });

  it("rejects tampered payload or wrong secret", () => {
    const now = 1_750_000_000;
    const token = createSessionToken(sampleUser, TEST_SECRET, now);
    const [payload, sig] = token.split(".");

    expect(verifySessionToken(`${payload}x.${sig}`, TEST_SECRET, now + 10)).toBeNull();
    expect(
      verifySessionToken(token, "another-secret-with-more-than-32-characters-xyz", now + 10),
    ).toBeNull();
  });

  it("rejects expired tokens", () => {
    const now = 1_750_000_000;
    const token = createSessionToken(sampleUser, TEST_SECRET, now);
    expect(verifySessionToken(token, TEST_SECRET, now + 60 * 60 * 9)).toBeNull();
  });
});

describe("mock SSO state tokens", () => {
  it("verifies signed state and strips unsafe returnTo URLs", () => {
    const safeState = createMockSsoState("/scan", TEST_SECRET);
    expect(verifyMockSsoState(safeState, TEST_SECRET)).toEqual({ returnTo: "/scan" });

    const externalState = createMockSsoState("https://evil.example.com", TEST_SECRET);
    expect(verifyMockSsoState(externalState, TEST_SECRET)).toEqual({ returnTo: "/" });

    expect(verifyMockSsoState(`${safeState}tampered`, TEST_SECRET)).toBeNull();
  });
});
