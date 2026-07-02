import { describe, expect, it } from "vitest";
import { browserCommand, openCommand, openInBrowser } from "../../../src/util/open.ts";

describe("browserCommand", () => {
  it("picks the right opener per platform", () => {
    expect(browserCommand("darwin")).toBe("open");
    expect(browserCommand("win32")).toBe("start");
    expect(browserCommand("linux")).toBe("xdg-open");
  });
});

describe("openCommand", () => {
  it("never uses a shell on darwin/linux", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const { args, options } = openCommand("http://localhost:1/x", platform);
      expect("shell" in options && options.shell).toBeFalsy();
      expect(args).toEqual(["http://localhost:1/x"]);
    }
  });

  it("keeps shell metacharacters literal on win32", () => {
    const target = 'http://localhost:1/#a&b"|calc^<>';
    const { cmd, args, options } = openCommand(target, "win32");
    expect(cmd).toBe("cmd.exe");
    expect(options.windowsVerbatimArguments).toBe(true);
    expect("shell" in options && options.shell).toBeFalsy();
    // Embedded quotes stripped, everything else inside one double-quoted token.
    expect(args[2]).toBe('start "" "http://localhost:1/#a&b|calc^<>"');
  });
});

describe("openInBrowser", () => {
  it("is best-effort and never throws", () => {
    // Force the linux opener so no browser actually launches on the test machine;
    // a missing xdg-open surfaces as an async 'error' event, which is swallowed.
    expect(() => openInBrowser("/no/such/report.html", "linux")).not.toThrow();
  });
});
