import { describe, it, expect } from "vitest";
import { signExamPassToken, verifyExamPassToken } from "@/lib/exams/pass-tokens";

describe("Examination QR Pass Token Unit Tests", () => {
  const secret = "unit-test-exam-pass-secret-32-chars-minimum-0001";
  const studentId = "11111111-2222-3333-4444-555555555555";

  it("signs and verifies a compact TUP1 pass token with studentId and passVersion", () => {
    const token = signExamPassToken({ studentId, passVersion: 1 }, secret);
    expect(token.startsWith("TUP1.")).toBe(true);
    // Compact payload ensures reliable high-error-correction paper ID printing
    expect(token.length).toBeLessThan(100);

    const verified = verifyExamPassToken(token, secret);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.data.studentId).toBe(studentId);
      expect(verified.data.passVersion).toBe(1);
    }
  });

  it("rejects tampered tokens, wrong secrets, and non-pass QR codes", () => {
    const token = signExamPassToken({ studentId, passVersion: 2 }, secret);

    // Tampered signature
    const tampered = `${token.slice(0, -2)}AA`;
    expect(verifyExamPassToken(tampered, secret).ok).toBe(false);

    // Wrong signing secret
    expect(verifyExamPassToken(token, "another-different-secret-32-chars-minimum-9999").ok).toBe(
      false,
    );

    // Lecture QR token (TU1.) must not be accepted as a student Exam Pass (TUP1.)
    expect(verifyExamPassToken("TU1.abc.def", secret).ok).toBe(false);
    expect(verifyExamPassToken("TU/2023/CSC/0042", secret).ok).toBe(false);
  });
});
