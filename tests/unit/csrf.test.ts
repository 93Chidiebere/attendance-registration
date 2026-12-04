import { describe, it, expect } from "vitest";
import { generateCsrfToken, sanitizeReturnTo, verifyCsrfPair } from "@/lib/auth/csrf";

describe("CSRF verification", () => {
  it("accepts matching double-submit tokens and rejects mismatches", () => {
    const token = generateCsrfToken();
    expect(verifyCsrfPair(token, token)).toBe(true);
    expect(verifyCsrfPair(token, `${token}x`)).toBe(false);
    expect(verifyCsrfPair(token, undefined)).toBe(false);
    expect(verifyCsrfPair(undefined, token)).toBe(false);
  });
});

describe("sanitizeReturnTo", () => {
  it("allows relative app paths and rejects open redirects", () => {
    expect(sanitizeReturnTo("/lecturer/today")).toBe("/lecturer/today");
    expect(sanitizeReturnTo("/")).toBe("/");
    expect(sanitizeReturnTo(null)).toBe("/");
    expect(sanitizeReturnTo("https://attacker.com")).toBe("/");
    expect(sanitizeReturnTo("//attacker.com/phish")).toBe("/");
    expect(sanitizeReturnTo("/\\attacker.com")).toBe("/");
  });
});
