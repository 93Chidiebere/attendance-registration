import pino from "pino";

/**
 * Redaction paths enforcing Section 16:
 * Never log raw face frames, session secrets, tokens, cookies, or credentials.
 */
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "*.password",
  "*.token",
  "*.sessionSecret",
  "*.session_secret",
  "*.secret",
  "*.rawFrame",
  "*.raw_frame",
  "*.frames",
  "*.faceFrames",
  "*.embedding",
  "password",
  "token",
  "sessionSecret",
  "session_secret",
  "rawFrame",
  "raw_frame",
  "frames",
  "faceFrames",
  "embedding",
];

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: {
    paths: REDACT_PATHS,
    censor: "[REDACTED]",
  },
  base: {
    service: "campus-attendance-pwa",
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});
