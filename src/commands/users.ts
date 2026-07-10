import { randomBytes } from "node:crypto";
import { hashPassword } from "../server/auth.ts";
import type { AuthStore } from "../server/store/auth.ts";
import { ExitCode } from "../util/exit.ts";
import { logInfo } from "../util/log.ts";

export interface UsersArgs {
  action: "add" | "list" | "passwd" | "rm";
  username?: string;
  role?: "admin" | "readonly";
  /** Omit to auto-generate one (printed once — nothing else shows it again). */
  password?: string;
}

type ServerModule = { openAuthStore: (file?: string) => AuthStore };

function generatePassword(): string {
  return randomBytes(18).toString("base64url");
}

/**
 * `pg-explain users add|list|passwd|rm` — manage team-auth accounts. Any user
 * existing switches the studio/serve into team mode (login required) on next
 * start; a fresh install has none, so this command is opt-in, not required.
 * Dynamically imports the server bundle (better-sqlite3) like studio/monitor/serve.
 */
export async function runUsers(args: UsersArgs): Promise<ExitCode> {
  const mod = (await import(new URL("./server.js", import.meta.url).href)) as ServerModule;
  const store = mod.openAuthStore();
  try {
    switch (args.action) {
      case "add": {
        if (!args.username) throw new Error("users add requires a username");
        if (store.getUserByUsername(args.username)) {
          logInfo(`A user named '${args.username}' already exists.`);
          return ExitCode.Usage;
        }
        const password = args.password ?? generatePassword();
        const role = args.role ?? "readonly";
        store.createUser(args.username, hashPassword(password), role);
        logInfo(`Created user '${args.username}' (${role}).`);
        if (!args.password) logInfo(`Generated password: ${password}\n(shown once — save it now)`);
        logInfo(
          "\nThis switches team mode on: the ephemeral per-session token no longer applies " +
            "once you restart studio/serve — log in with this account instead.",
        );
        return ExitCode.Success;
      }
      case "list": {
        const users = store.listUsers();
        if (users.length === 0) {
          logInfo("No users configured — running in local (token) mode.");
          return ExitCode.Success;
        }
        for (const u of users) {
          const last = u.lastLoginTs ? new Date(u.lastLoginTs).toISOString() : "never";
          logInfo(`${u.username}\t${u.role}\tlast login: ${last}`);
        }
        return ExitCode.Success;
      }
      case "passwd": {
        if (!args.username) throw new Error("users passwd requires a username");
        const user = store.getUserByUsername(args.username);
        if (!user) {
          logInfo(`No such user '${args.username}'.`);
          return ExitCode.Usage;
        }
        const password = args.password ?? generatePassword();
        store.setPassword(user.id, hashPassword(password));
        store.deleteSessionsForUser(user.id); // a password reset should end existing sessions
        logInfo(`Password updated for '${args.username}'.`);
        if (!args.password) logInfo(`Generated password: ${password}\n(shown once — save it now)`);
        return ExitCode.Success;
      }
      case "rm": {
        if (!args.username) throw new Error("users rm requires a username");
        const user = store.getUserByUsername(args.username);
        if (!user || !store.deleteUser(user.id)) {
          logInfo(`No such user '${args.username}'.`);
          return ExitCode.Usage;
        }
        logInfo(`Removed user '${args.username}'.`);
        return ExitCode.Success;
      }
    }
  } finally {
    store.close();
  }
}
