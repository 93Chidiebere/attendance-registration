import { describe, it, expect } from "vitest";
import { sanitizeAuditPayload } from "@/lib/audit/logger";

describe("audit payload redaction (Section 16)", () => {
  it("recursively redacts secrets, tokens, passwords, and raw biometric frames", () => {
    const cleaned = sanitizeAuditPayload({
      role: "student",
      token: "signed-secret-token",
      session_secret: "256-bit-secret",
      nested: {
        raw_frame: "data:image/jpeg;base64,...",
        embedding: [0.1, 0.2, 0.3],
        safeField: "kept",
      },
    });

    expect(cleaned).toEqual({
      role: "student",
      token: "[REDACTED]",
      session_secret: "[REDACTED]",
      nested: {
        raw_frame: "[REDACTED]",
        embedding: "[REDACTED]",
        safeField: "kept",
      },
    });
  });
});
