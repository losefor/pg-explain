/**
 * Team-auth crypto primitives: password hashing (scrypt), session tokens, and API
 * keys. Pure functions over node:crypto — no store access, no HTTP — so each is
 * unit-testable without a database or a server.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export type Role = "readonly" | "admin";

const SCRYPT_N = 2 ** 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
// Default maxmem (32MiB) sits exactly at 128*N*r for N=2^15 — round up to give
// scrypt headroom rather than ride the boundary of ERR_CRYPTO_INVALID_SCRYPT_PARAMS.
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/** Hash a password for storage: `scrypt$N$r$p$<saltHex>$<hashHex>`. Self-describing
 *  so a future cost-parameter bump doesn't invalidate already-stored hashes. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** Verify a password against a hashPassword() string. Constant-time comparison;
 *  never throws (a malformed stored hash just fails to verify). */
export function verifyPassword(password: string, stored: string): boolean {
  try {
    const parts = stored.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const [, nStr, rStr, pStr, saltHex, hashHex] = parts;
    const salt = Buffer.from(saltHex as string, "hex");
    const expected = Buffer.from(hashHex as string, "hex");
    const actual = scryptSync(password, salt, expected.length, {
      N: Number(nStr),
      r: Number(rStr),
      p: Number(pStr),
      maxmem: SCRYPT_MAXMEM,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** A new, unguessable session token (raw — this is what goes in the cookie). */
export function newSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/** Sha256 of a session token / API key secret — what's stored in the database, so
 *  a DB leak alone doesn't hand over live sessions or keys. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const API_KEY_PREFIX = "pgx";

/** Generate a new API key: the full token to show the user once, plus the parts
 *  the store persists (a plaintext lookup prefix + the secret's hash). */
export function newApiKey(): { token: string; lookup: string; secretHash: string } {
  const lookup = randomBytes(6).toString("hex");
  const secret = randomBytes(24).toString("hex");
  return {
    token: `${API_KEY_PREFIX}_${lookup}_${secret}`,
    lookup,
    secretHash: hashToken(secret),
  };
}

/** Parse `pgx_<lookup>_<secret>` from an Authorization: Bearer value. Null if the
 *  shape doesn't match (so callers can fall through to session-cookie auth). */
export function parseApiKey(token: string): { lookup: string; secret: string } | null {
  const m = /^pgx_([0-9a-f]{12})_([0-9a-f]{48})$/.exec(token);
  return m ? { lookup: m[1] as string, secret: m[2] as string } : null;
}
