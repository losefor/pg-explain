import { describe, expect, it } from "vitest";
import {
  hashPassword,
  hashToken,
  newApiKey,
  newSessionToken,
  parseApiKey,
  verifyPassword,
} from "../../../src/server/auth.ts";

describe("hashPassword / verifyPassword", () => {
  it("verifies the correct password and rejects a wrong one", () => {
    const stored = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", stored)).toBe(true);
    expect(verifyPassword("wrong", stored)).toBe(false);
  });

  it("encodes scheme + params + a random salt, so two hashes of the same password differ", () => {
    const a = hashPassword("same-password");
    const b = hashPassword("same-password");
    expect(a).not.toBe(b); // random salt per call
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("same-password", a)).toBe(true);
    expect(verifyPassword("same-password", b)).toBe(true);
  });

  it("never throws on a malformed stored hash — just fails to verify", () => {
    expect(verifyPassword("x", "not-a-real-hash")).toBe(false);
    expect(verifyPassword("x", "")).toBe(false);
    expect(verifyPassword("x", "scrypt$bad$bad$bad$zz$zz")).toBe(false);
  });
});

describe("newSessionToken", () => {
  it("returns distinct, sufficiently long random tokens", () => {
    const a = newSessionToken();
    const b = newSessionToken();
    expect(a).not.toBe(b);
    expect(a).toHaveLength(64); // 32 bytes hex-encoded
  });
});

describe("hashToken", () => {
  it("is deterministic sha256", () => {
    expect(hashToken("abc")).toBe(hashToken("abc"));
    expect(hashToken("abc")).not.toBe(hashToken("abd"));
    expect(hashToken("abc")).toHaveLength(64);
  });
});

describe("newApiKey / parseApiKey", () => {
  it("round-trips: the token parses back to the same lookup, and the secret hashes to secretHash", () => {
    const key = newApiKey();
    expect(key.token).toMatch(/^pgx_[0-9a-f]{12}_[0-9a-f]{48}$/);
    const parsed = parseApiKey(key.token);
    expect(parsed?.lookup).toBe(key.lookup);
    expect(hashToken(parsed?.secret ?? "")).toBe(key.secretHash);
  });

  it("rejects a token that doesn't match the pgx_<lookup>_<secret> shape", () => {
    expect(parseApiKey("not-a-key")).toBeNull();
    expect(parseApiKey("pgx_short_short")).toBeNull();
    expect(parseApiKey("Bearer pgx_abc")).toBeNull();
  });
});
