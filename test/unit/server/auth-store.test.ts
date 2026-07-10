import { describe, expect, it } from "vitest";
import { openAuthStore } from "../../../src/server/store/auth.ts";

describe("openAuthStore", () => {
  it("creates a user and finds it by username or id", () => {
    const store = openAuthStore(":memory:");
    const u = store.createUser("alice", "hash1", "admin");
    expect(store.getUserByUsername("alice")?.id).toBe(u.id);
    expect(store.getUserByUsername("alice")?.passwordHash).toBe("hash1");
    expect(store.getUserById(u.id)?.username).toBe("alice");
    expect(store.getUserByUsername("nobody")).toBeNull();
    store.close();
  });

  it("rejects a duplicate username (unique constraint)", () => {
    const store = openAuthStore(":memory:");
    store.createUser("alice", "hash1", "admin");
    expect(() => store.createUser("alice", "hash2", "readonly")).toThrow();
    store.close();
  });

  it("setPassword updates the hash; deleteUser removes the user and their sessions", () => {
    const store = openAuthStore(":memory:");
    const u = store.createUser("bob", "old", "readonly");
    expect(store.setPassword(u.id, "new")).toBe(true);
    expect(store.getUserById(u.id)).toBeTruthy();
    expect(store.getUserByUsername("bob")?.passwordHash).toBe("new");

    store.createSession("tok-hash", u.id, 1000);
    expect(store.touchSession("tok-hash", 1000, 60_000)?.userId).toBe(u.id);

    expect(store.deleteUser(u.id)).toBe(true);
    expect(store.getUserById(u.id)).toBeNull();
    expect(store.touchSession("tok-hash", 1001, 60_000)).toBeNull(); // session gone too
    expect(store.deleteUser(u.id)).toBe(false); // already gone
    store.close();
  });

  it("touchSession slides the idle expiry and expires after idleMs of inactivity", () => {
    const store = openAuthStore(":memory:");
    const u = store.createUser("carol", "h", "admin");
    store.createSession("s1", u.id, 1000);
    expect(store.touchSession("s1", 1000 + 30_000, 60_000)?.username).toBe("carol"); // within window
    expect(store.touchSession("s1", 1000 + 30_000 + 61_000, 60_000)).toBeNull(); // idle too long since last touch
    store.close();
  });

  it("deleteSessionsForUser removes every session for that user only", () => {
    const store = openAuthStore(":memory:");
    const a = store.createUser("a", "h", "readonly");
    const b = store.createUser("b", "h", "readonly");
    store.createSession("sa", a.id, 1000);
    store.createSession("sb", b.id, 1000);
    store.deleteSessionsForUser(a.id);
    expect(store.touchSession("sa", 1000, 60_000)).toBeNull();
    expect(store.touchSession("sb", 1000, 60_000)?.userId).toBe(b.id);
    store.close();
  });

  it("pruneExpiredSessions deletes only sessions past the idle window", () => {
    const store = openAuthStore(":memory:");
    const u = store.createUser("d", "h", "readonly");
    store.createSession("fresh", u.id, 100_000);
    store.createSession("stale", u.id, 0);
    store.pruneExpiredSessions(100_000, 60_000); // cutoff = 40_000
    expect(store.touchSession("fresh", 100_000, 60_000)).toBeTruthy();
    expect(store.touchSession("stale", 100_000, 60_000)).toBeNull();
    store.close();
  });

  it("creates an API key, looks it up by lookup, and touches last_used_ts", () => {
    const store = openAuthStore(":memory:");
    const k = store.createApiKey("ci-bot", "abc123", "secrethash", "readonly");
    const found = store.getApiKeyByLookup("abc123");
    expect(found?.id).toBe(k.id);
    expect(found?.secretHash).toBe("secrethash");
    expect(found?.lastUsedTs).toBeNull();
    store.touchApiKey(k.id, 5000);
    expect(store.getApiKeyByLookup("abc123")?.lastUsedTs).toBe(5000);
    expect(store.deleteApiKey(k.id)).toBe(true);
    expect(store.getApiKeyByLookup("abc123")).toBeNull();
    store.close();
  });

  it("listUsers / listApiKeys reflect team-mode detection (empty by default)", () => {
    const store = openAuthStore(":memory:");
    expect(store.listUsers()).toEqual([]);
    store.createUser("x", "h", "admin");
    expect(store.listUsers()).toHaveLength(1);
    expect(store.listApiKeys()).toEqual([]);
    store.close();
  });
});
