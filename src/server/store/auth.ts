/**
 * Team-auth store: users, sessions, and API keys. Opens the SAME SQLite file as
 * the studio store (studio.db under dataDir()) but owns its own tables, following
 * the monitor store's pattern — a separate `Database` handle, WAL mode, additive
 * migrations via PRAGMA table_info + ALTER TABLE.
 *
 * "Team mode" is simply: does this store have any users? createApp checks
 * listUsers().length > 0 to decide whether to require login at all — see auth.ts
 * for the crypto and app.ts for the middleware.
 */
import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import type { Role } from "../auth.ts";
import { dataDir } from "./sqlite.ts";

export interface UserRecord {
  id: string;
  username: string;
  role: Role;
  createdAt: number;
  lastLoginTs: number | null;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  lookup: string;
  role: Role;
  createdAt: number;
  lastUsedTs: number | null;
}

export interface AuthStore {
  listUsers(): UserRecord[];
  getUserByUsername(username: string): (UserRecord & { passwordHash: string }) | null;
  getUserById(id: string): UserRecord | null;
  createUser(username: string, passwordHash: string, role: Role): UserRecord;
  setPassword(id: string, passwordHash: string): boolean;
  deleteUser(id: string): boolean;
  recordLogin(id: string, ts: number): void;

  createSession(tokenHash: string, userId: string, now: number): void;
  /** Looks up a session by its token hash and touches last_seen_ts (sliding expiry). */
  touchSession(
    tokenHash: string,
    now: number,
    idleMs: number,
  ): { userId: string; role: Role; username: string } | null;
  deleteSession(tokenHash: string): void;
  deleteSessionsForUser(userId: string): void;
  pruneExpiredSessions(now: number, idleMs: number): void;

  listApiKeys(): ApiKeyRecord[];
  createApiKey(name: string, lookup: string, secretHash: string, role: Role): ApiKeyRecord;
  /** Looks up a key by its plaintext lookup segment; caller verifies the secret hash. */
  getApiKeyByLookup(lookup: string): (ApiKeyRecord & { secretHash: string }) | null;
  touchApiKey(id: string, now: number): void;
  deleteApiKey(id: string): boolean;

  close(): void;
}

type Row = Record<string, unknown>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL, created_at INTEGER NOT NULL, last_login_ts INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, lookup TEXT NOT NULL UNIQUE,
  secret_hash TEXT NOT NULL, role TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_used_ts INTEGER
);
`;

function toUser(r: Row): UserRecord {
  return {
    id: r.id as string,
    username: r.username as string,
    role: r.role as Role,
    createdAt: Number(r.created_at),
    lastLoginTs: r.last_login_ts == null ? null : Number(r.last_login_ts),
  };
}

function toApiKey(r: Row): ApiKeyRecord {
  return {
    id: r.id as string,
    name: r.name as string,
    lookup: r.lookup as string,
    role: r.role as Role,
    createdAt: Number(r.created_at),
    lastUsedTs: r.last_used_ts == null ? null : Number(r.last_used_ts),
  };
}

export function openAuthStore(file?: string): AuthStore {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = file ?? `${dir}/studio.db`;
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA);

  return {
    listUsers: () =>
      (db.prepare("SELECT * FROM users ORDER BY username").all() as Row[]).map(toUser),

    getUserByUsername: (username) => {
      const r = db.prepare("SELECT * FROM users WHERE username = ?").get(username) as
        | Row
        | undefined;
      return r ? { ...toUser(r), passwordHash: r.password_hash as string } : null;
    },

    getUserById: (id) => {
      const r = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
      return r ? toUser(r) : null;
    },

    createUser: (username, passwordHash, role) => {
      const id = crypto.randomUUID();
      const createdAt = Date.now();
      db.prepare(
        "INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(id, username, passwordHash, role, createdAt);
      return { id, username, role, createdAt, lastLoginTs: null };
    },

    setPassword: (id, passwordHash) =>
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, id).changes >
      0,

    deleteUser: (id) => {
      const changed = db.prepare("DELETE FROM users WHERE id = ?").run(id).changes > 0;
      if (changed) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
      return changed;
    },

    recordLogin: (id, ts) => {
      db.prepare("UPDATE users SET last_login_ts = ? WHERE id = ?").run(ts, id);
    },

    createSession: (tokenHash, userId, now) => {
      db.prepare(
        "INSERT INTO sessions (token_hash, user_id, created_at, last_seen_ts) VALUES (?, ?, ?, ?)",
      ).run(tokenHash, userId, now, now);
    },

    touchSession: (tokenHash, now, idleMs) => {
      const row = db
        .prepare(
          `SELECT s.last_seen_ts AS last_seen_ts, u.id AS user_id, u.role AS role, u.username AS username
           FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        )
        .get(tokenHash) as Row | undefined;
      if (!row) return null;
      if (now - Number(row.last_seen_ts) > idleMs) return null; // expired — caller should also delete it
      db.prepare("UPDATE sessions SET last_seen_ts = ? WHERE token_hash = ?").run(now, tokenHash);
      return {
        userId: row.user_id as string,
        role: row.role as Role,
        username: row.username as string,
      };
    },

    deleteSession: (tokenHash) => {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    },

    deleteSessionsForUser: (userId) => {
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    },

    pruneExpiredSessions: (now, idleMs) => {
      db.prepare("DELETE FROM sessions WHERE last_seen_ts < ?").run(now - idleMs);
    },

    listApiKeys: () =>
      (db.prepare("SELECT * FROM api_keys ORDER BY name").all() as Row[]).map(toApiKey),

    createApiKey: (name, lookup, secretHash, role) => {
      const id = crypto.randomUUID();
      const createdAt = Date.now();
      db.prepare(
        "INSERT INTO api_keys (id, name, lookup, secret_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(id, name, lookup, secretHash, role, createdAt);
      return { id, name, lookup, role, createdAt, lastUsedTs: null };
    },

    getApiKeyByLookup: (lookup) => {
      const r = db.prepare("SELECT * FROM api_keys WHERE lookup = ?").get(lookup) as
        | Row
        | undefined;
      return r ? { ...toApiKey(r), secretHash: r.secret_hash as string } : null;
    },

    touchApiKey: (id, now) => {
      db.prepare("UPDATE api_keys SET last_used_ts = ? WHERE id = ?").run(now, id);
    },

    deleteApiKey: (id) => db.prepare("DELETE FROM api_keys WHERE id = ?").run(id).changes > 0,

    close: () => db.close(),
  };
}
