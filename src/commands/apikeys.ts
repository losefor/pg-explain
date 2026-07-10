import { newApiKey } from "../server/auth.ts";
import type { AuthStore } from "../server/store/auth.ts";
import { ExitCode } from "../util/exit.ts";
import { logInfo } from "../util/log.ts";

export interface ApiKeysArgs {
  action: "create" | "list" | "rm";
  name?: string;
  role?: "admin" | "readonly";
  id?: string;
}

type ServerModule = { openAuthStore: (file?: string) => AuthStore };

/**
 * `pg-explain apikeys create|list|rm` — manage machine credentials for the
 * `Authorization: Bearer pgx_<lookup>_<secret>` auth path (team mode only; the
 * key still needs at least one user to exist for the studio to require login at
 * all). Mirrors users.ts: dynamically imports the server bundle.
 */
export async function runApiKeys(args: ApiKeysArgs): Promise<ExitCode> {
  const mod = (await import(new URL("./server.js", import.meta.url).href)) as ServerModule;
  const store = mod.openAuthStore();
  try {
    switch (args.action) {
      case "create": {
        if (!args.name) throw new Error("apikeys create requires a name");
        const role = args.role ?? "readonly";
        const key = newApiKey();
        const rec = store.createApiKey(args.name, key.lookup, key.secretHash, role);
        logInfo(`Created API key '${args.name}' (${role}), id ${rec.id}.`);
        logInfo(`Token: ${key.token}\n(shown once — nothing else can show it again)`);
        return ExitCode.Success;
      }
      case "list": {
        const keys = store.listApiKeys();
        if (keys.length === 0) {
          logInfo("No API keys.");
          return ExitCode.Success;
        }
        for (const k of keys) {
          const last = k.lastUsedTs ? new Date(k.lastUsedTs).toISOString() : "never";
          logInfo(`${k.id}\t${k.name}\t${k.role}\tlast used: ${last}`);
        }
        return ExitCode.Success;
      }
      case "rm": {
        if (!args.id) throw new Error("apikeys rm requires an id (see `apikeys list`)");
        if (!store.deleteApiKey(args.id)) {
          logInfo(`No such API key '${args.id}'.`);
          return ExitCode.Usage;
        }
        logInfo(`Removed API key '${args.id}'.`);
        return ExitCode.Success;
      }
    }
  } finally {
    store.close();
  }
}
