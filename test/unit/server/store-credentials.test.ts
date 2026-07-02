import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AppError } from "../../../src/diagnostics/diagnostic.ts";
import type { Credentials } from "../../../src/server/store/credentials.ts";
import { loadKeychain } from "../../../src/server/store/credentials.ts";
import { openStore } from "../../../src/server/store/sqlite.ts";

/** Map-backed fake keychain — no OS daemon needed in CI. */
function fakeKeychain(entries = new Map<string, string>()): Credentials & {
  entries: Map<string, string>;
} {
  return {
    entries,
    get: (id) => entries.get(id) ?? null,
    set: (id, pw) => void entries.set(id, pw),
    delete: (id) => entries.delete(id),
  };
}

const tmp = mkdtempSync(join(tmpdir(), "pgx-store-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("store with a keychain backend", () => {
  it("stores passwords in the keychain, never in the sqlite column", () => {
    const kc = fakeKeychain();
    const store = openStore(":memory:", kc);
    expect(store.passwordBackend).toBe("keychain");

    const created = store.createConnection({ name: "prod", password: "s3cret" });
    expect(kc.entries.get(created.id)).toBe("s3cret");
    expect(created.hasPassword).toBe(true);
    expect(created.passwordStorage).toBe("keychain");
    expect("password" in created).toBe(false);

    // getConnection resolves through the keychain.
    expect(store.getConnection(created.id)?.password).toBe("s3cret");

    // list never leaks it either.
    const listed = store.listConnections().find((c) => c.id === created.id);
    expect(listed?.passwordStorage).toBe("keychain");
    expect(JSON.stringify(listed)).not.toContain("s3cret");

    // delete removes the keychain entry too.
    store.deleteConnection(created.id);
    expect(kc.entries.has(created.id)).toBe(false);
  });

  it("falls back to file storage when the keychain write throws", () => {
    const kc = fakeKeychain();
    kc.set = () => {
      throw new Error("keychain locked");
    };
    const store = openStore(":memory:", kc);
    const created = store.createConnection({ name: "prod", password: "s3cret" });
    expect(created.passwordStorage).toBe("file");
    expect(store.getConnection(created.id)?.password).toBe("s3cret"); // still usable
  });

  it("clearing the password on update deletes the keychain entry", () => {
    const kc = fakeKeychain();
    const store = openStore(":memory:", kc);
    const created = store.createConnection({ name: "prod", password: "s3cret" });
    const updated = store.updateConnection(created.id, { name: "prod" });
    expect(updated?.hasPassword).toBe(false);
    expect(kc.entries.has(created.id)).toBe(false);
  });

  it("migrates existing plaintext passwords into the keychain on open", () => {
    const file = join(tmp, "migrate.db");
    // v1: no keychain — plaintext lands in the column.
    const before = openStore(file);
    const created = before.createConnection({ name: "legacy", password: "old-pw" });
    expect(before.passwordBackend).toBe("file");
    before.close();

    // v2: keychain available — row is moved on open.
    const kc = fakeKeychain();
    const after = openStore(file, kc);
    expect(kc.entries.get(created.id)).toBe("old-pw");
    const pub = after.listConnections().find((c) => c.id === created.id);
    expect(pub?.passwordStorage).toBe("keychain");
    expect(after.getConnection(created.id)?.password).toBe("old-pw");
    after.close();
  });

  it("throws PGX_KEYCHAIN_UNAVAILABLE for a keychain ref when no backend is usable", () => {
    const file = join(tmp, "orphan.db");
    const withKc = openStore(file, fakeKeychain());
    const created = withKc.createConnection({ name: "prod", password: "s3cret" });
    withKc.close();

    const without = openStore(file); // keychain gone
    try {
      without.getConnection(created.id);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).diagnostic.code).toBe("PGX_KEYCHAIN_UNAVAILABLE");
    }
    without.close();
  });
});

describe("loadKeychain", () => {
  it("returns null when PGEXPLAIN_NO_KEYCHAIN is set", async () => {
    process.env.PGEXPLAIN_NO_KEYCHAIN = "1";
    try {
      expect(await loadKeychain()).toBeNull();
    } finally {
      delete process.env.PGEXPLAIN_NO_KEYCHAIN;
    }
  });
});
