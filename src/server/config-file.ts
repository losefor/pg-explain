/**
 * Fleet config for `pg-explain serve`: one JSON file listing the databases to
 * monitor. JSON (not YAML) keeps it zero-dep — the file is a simple project list,
 * and `${ENV_VAR}` substitution means secrets (DSN passwords) live in the
 * environment, never in the file. `${VAR:-default}` supplies a fallback.
 *
 * Pure except for reading the file + process.env; parseFleetConfig() is unit-tested.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { parseDurationMs } from "../db/explain.ts";

const DEFAULT_INTERVAL = "60s";
const DEFAULT_RETENTION = "14d";

const RawProject = z.object({
  name: z.string().min(1),
  dsn: z.string().min(1),
  interval: z.string().optional(),
  retention: z.string().optional(),
});

const RawConfig = z
  .object({
    host: z.string().optional(),
    port: z.number().int().min(0).max(65535).optional(),
    interval: z.string().optional(),
    retention: z.string().optional(),
    projects: z.array(RawProject).min(1),
  })
  .strict();

export interface FleetProject {
  name: string;
  dsn: string;
  intervalMs: number;
  retentionMs: number;
}

export interface FleetConfig {
  host?: string;
  port?: number;
  projects: FleetProject[];
}

/** Replace `${VAR}` / `${VAR:-default}` from process.env. Throws on an undefined var
 *  with no default — a missing secret should fail loudly, not silently blank out a DSN. */
export function substituteEnv(text: string): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name, def) => {
    const v = process.env[name];
    if (v === undefined && def === undefined)
      throw new Error(`config references undefined environment variable \${${name}}`);
    return v ?? def ?? "";
  });
}

/** Parse + validate config text (env already available). Resolves per-project defaults. */
export function parseFleetConfig(text: string): FleetConfig {
  const raw = RawConfig.parse(JSON.parse(substituteEnv(text)));
  const dItv = raw.interval ?? DEFAULT_INTERVAL;
  const dRet = raw.retention ?? DEFAULT_RETENTION;
  const names = new Set<string>();
  const projects = raw.projects.map((p) => {
    if (names.has(p.name)) throw new Error(`duplicate project name '${p.name}'`);
    names.add(p.name);
    return {
      name: p.name,
      dsn: p.dsn,
      intervalMs: parseDurationMs(p.interval ?? dItv),
      retentionMs: parseDurationMs(p.retention ?? dRet),
    };
  });
  return { host: raw.host, port: raw.port, projects };
}

/** Read + parse a fleet config file, wrapping errors with the path for a clear CLI message. */
export function loadFleetConfig(path: string): FleetConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`cannot read config '${path}': ${(e as Error).message}`);
  }
  try {
    return parseFleetConfig(text);
  } catch (e) {
    if (e instanceof z.ZodError)
      throw new Error(
        `invalid config '${path}': ${e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
      );
    throw new Error(`invalid config '${path}': ${(e as Error).message}`);
  }
}
