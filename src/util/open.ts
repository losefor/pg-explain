import { type SpawnOptions, spawn } from "node:child_process";

export interface OpenCommand {
  cmd: string;
  args: string[];
  options: SpawnOptions;
}

/**
 * Build the OS command that opens a file/URL with the default app — with no
 * shell involved, so shell metacharacters in the target are never interpreted.
 * On Windows `start` is a cmd builtin: run it via `cmd /s /c` with the target
 * fully double-quoted (embedded quotes stripped), the approach the `open`
 * package has battle-tested — `& | < > ^` inside the target stay literal.
 */
export function openCommand(target: string, platform: NodeJS.Platform): OpenCommand {
  const base: SpawnOptions = { stdio: "ignore", detached: true };
  if (platform === "win32") {
    const quoted = `"${target.replaceAll('"', "")}"`;
    return {
      cmd: "cmd.exe",
      args: ["/s", "/c", `start "" ${quoted}`],
      options: { ...base, windowsVerbatimArguments: true },
    };
  }
  const cmd = platform === "darwin" ? "open" : "xdg-open"; // linux / bsd
  return { cmd, args: [target], options: base };
}

/** The opener binary per platform (kept for display/tests). */
export function browserCommand(platform: NodeJS.Platform): string {
  return openCommand("", platform).cmd === "cmd.exe" ? "start" : openCommand("", platform).cmd;
}

/**
 * Open a file in the default browser. Best-effort and non-fatal: a missing opener
 * (e.g. headless Linux) is swallowed so the command still succeeds. Detached so we
 * don't block on the browser process.
 */
export function openInBrowser(target: string, platform: NodeJS.Platform = process.platform): void {
  const { cmd, args, options } = openCommand(target, platform);
  try {
    const child = spawn(cmd, args, options);
    child.on("error", () => {}); // opener not found → ignore
    child.unref();
  } catch {
    // never let opening a report fail the command
  }
}
