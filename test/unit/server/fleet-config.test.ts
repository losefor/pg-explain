import { afterEach, describe, expect, it } from "vitest";
import { parseFleetConfig, substituteEnv } from "../../../src/server/config-file.ts";

/** Build a literal `${NAME}` / `${NAME:-default}` placeholder (assembled so biome
 *  doesn't mistake the substitution input under test for a template-literal typo). */
const ref = (name: string, def?: string): string =>
  `\${${name}${def === undefined ? "" : `:-${def}`}}`;

const saved: Record<string, string | undefined> = {};
const setEnv = (k: string, v: string | undefined) => {
  saved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
};
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("substituteEnv", () => {
  it("substitutes a defined var and honors a :- default", () => {
    setEnv("PGX_TEST_PASS", "s3cret");
    setEnv("PGX_TEST_MISSING", undefined);
    expect(substituteEnv(`pw=${ref("PGX_TEST_PASS")}`)).toBe("pw=s3cret");
    expect(substituteEnv(`h=${ref("PGX_TEST_MISSING", "localhost")}`)).toBe("h=localhost");
  });

  it("throws on an undefined var with no default (a missing secret must fail loud)", () => {
    setEnv("PGX_TEST_ABSENT", undefined);
    expect(() => substituteEnv(ref("PGX_TEST_ABSENT"))).toThrow(/undefined environment variable/);
  });
});

describe("parseFleetConfig", () => {
  it("parses projects, resolves per-project + default durations, substitutes the DSN", () => {
    setEnv("PGX_PROD_PASS", "hunter2");
    const cfg = parseFleetConfig(
      JSON.stringify({
        interval: "30s",
        projects: [
          { name: "prod", dsn: `postgres://u:${ref("PGX_PROD_PASS")}@h/db` },
          { name: "staging", dsn: "postgres://h/s", interval: "2min", retention: "7d" },
        ],
      }),
    );
    expect(cfg.projects[0]?.dsn).toBe("postgres://u:hunter2@h/db");
    expect(cfg.projects[0]?.intervalMs).toBe(30_000); // inherits top-level default
    expect(cfg.projects[1]?.intervalMs).toBe(120_000); // per-project override
    expect(cfg.projects[1]?.retentionMs).toBe(7 * 86_400_000);
  });

  it("rejects duplicate project names", () => {
    expect(() =>
      parseFleetConfig(
        JSON.stringify({
          projects: [
            { name: "a", dsn: "d1" },
            { name: "a", dsn: "d2" },
          ],
        }),
      ),
    ).toThrow(/duplicate project name 'a'/);
  });

  it("rejects an empty project list and unknown keys", () => {
    expect(() => parseFleetConfig(JSON.stringify({ projects: [] }))).toThrow();
    expect(() =>
      parseFleetConfig(JSON.stringify({ projects: [{ name: "a", dsn: "d" }], bogus: 1 })),
    ).toThrow();
  });
});
