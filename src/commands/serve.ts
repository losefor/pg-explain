import { formatPreflight, runPreflight, worstStatus } from "../monitor/preflight.ts";
import { type FleetConfig, loadFleetConfig } from "../server/config-file.ts";
import type { ServeHandle } from "../server/serve.ts";
import { ExitCode } from "../util/exit.ts";
import { logInfo } from "../util/log.ts";

export interface ServeArgs {
  config: string;
  host?: string;
  port?: string;
  /** Allow binding a non-loopback host (SSRF/credential risk). */
  unsafeHost: boolean;
  /** Acknowledge binding non-loopback with zero users configured (team auth). */
  unsafeNoAuth?: boolean;
  /** Run the onboarding checklist against every project's connection and exit. */
  check?: boolean;
}

type ServerModule = {
  startServe: (
    cfg: FleetConfig,
    opts: { host: string; port: number; unsafeNoAuth?: boolean },
  ) => Promise<ServeHandle>;
};

/**
 * `pg-explain serve` — run the studio + one collector per project from a config
 * file. Config is parsed CLI-side (no native deps); the server bundle is then
 * dynamically imported, mirroring `studio`/`monitor` so plain CLI use stays native-free.
 */
export async function runServe(args: ServeArgs): Promise<ExitCode> {
  const cfg = loadFleetConfig(args.config);

  if (args.check) {
    const results = await Promise.all(
      cfg.projects.map(async (p) => ({
        name: p.name,
        checks: await runPreflight({ dsn: p.dsn, connectTimeoutMs: 10_000 }),
      })),
    );
    for (const r of results) logInfo(formatPreflight(r.name, r.checks));
    const worst = worstStatus(results.flatMap((r) => r.checks));
    return worst === "fail" ? ExitCode.Usage : ExitCode.Success;
  }

  const host = args.host ?? cfg.host ?? "127.0.0.1";
  const port = args.port ? Number(args.port) : (cfg.port ?? 5177);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(`Invalid port '${args.port ?? cfg.port}'`);

  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!loopback && !args.unsafeHost) {
    logInfo(
      `Refusing to bind ${host}: the studio connects to arbitrary databases, so exposing it off-loopback is an SSRF/credential risk. Pass --unsafe-host to override.`,
    );
    return ExitCode.Usage;
  }

  const mod = (await import(new URL("./server.js", import.meta.url).href)) as ServerModule;
  const server = await mod.startServe(cfg, { host, port, unsafeNoAuth: args.unsafeNoAuth });

  const pwWhere =
    server.passwordStorage === "keychain" ? "OS keychain" : "local file (~/.pgexplain, 0600)";
  logInfo(
    `\n  pgexplain serve  ${server.url}\n  monitoring ${cfg.projects.length} project(s)\n  saved passwords → ${pwWhere}\n  Press Ctrl-C to stop.\n`,
  );

  // Take over signal handling for a clean shutdown of every collector + the server.
  process.removeAllListeners("SIGINT");
  process.removeAllListeners("SIGTERM");
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      logInfo("\nShutting down…");
      server.close().finally(resolve);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return ExitCode.Success;
}
