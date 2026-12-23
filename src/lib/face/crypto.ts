import crypto from "crypto";
import { getEnv } from "@/lib/env";

const ALGO = "aes-256-gcm";

function deriveKey(rawSecret: string): Buffer {
  return crypto.createHash("sha256").update(rawSecret).digest();
}

/**
 * Encrypt sensitive biometric templates or short-lived flagged captures at rest (AES-256-GCM).
 * Format: v1.<iv_b64url>.<authTag_b64url>.<ciphertext_b64url>
 */
export function encryptBiometricPayload(
  plaintext: string,
  secret: string = getEnv().BIOMETRIC_ENCRYPTION_KEY,
): string {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptBiometricPayload(
  encryptedPayload: string,
  secret: string = getEnv().BIOMETRIC_ENCRYPTION_KEY,
): string {
  const parts = encryptedPayload.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted biometric payload format");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = deriveKey(secret);
  const decipher = crypto.createDecipheriv(ALGO, key, Buffer.from(ivB64!, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64!, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64!, "base64url")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function encryptEmbedding(embedding: number[], secret?: string): string {
  return encryptBiometricPayload(JSON.stringify(embedding), secret);
}

export function decryptEmbedding(encryptedPayload: string, secret?: string): number[] {
  const parsed = JSON.parse(decryptBiometricPayload(encryptedPayload, secret)) as unknown;
  if (!Array.isArray(parsed) || parsed.some((n) => typeof n !== "number")) {
    throw new Error("Corrupted biometric embedding template");
  }
  return parsed;
}
