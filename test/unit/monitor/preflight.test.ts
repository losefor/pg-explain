import { describe, expect, it, vi } from "vitest";

// Mock the DB layer so preflight is exercised without a real Postgres (matches
// the capture.test.ts pattern — no beforeEach mock-reset, each test sets its own).
vi.mock("../../../src/db/client.ts", () => ({ queryReadOnly: vi.fn() }));

import { queryReadOnly } from "../../../src/db/client.ts";
import { formatPreflight, runPreflight, worstStatus } from "../../../src/monitor/preflight.ts";

const mockQuery = vi.mocked(queryReadOnly);
const conn = { connectTimeoutMs: 1000 };

/** Route each preflight SQL statement to canned rows, keyed by a substring match.
 *  Longest key wins so specific queries (e.g. "pg_extension") aren't shadowed by
 *  the generic "SELECT 1" that checkConnect's bare probe also matches on. */
function stub(rows: Record<string, unknown[]>) {
  const byLength = Object.entries(rows).sort((a, b) => b[0].length - a[0].length);
  mockQuery.mockImplementation(async (_conn, sql: string) => {
    for (const [key, val] of byLength) if (sql.includes(key)) return val as never;
    return [] as never;
  });
}

const HEALTHY: Record<string, unknown[]> = {
  "SELECT 1": [{}],
  server_version_num: [{ n: "160004" }],
  "FROM pg_extension": [{}],
  "pg_stat_statements.track": [{ v: "top" }],
  track_io_timing: [{ v: "on" }],
  pg_auth_members: [{ is_super: false, has_monitor: true }],
  "FORMAT JSON": [{}],
};

describe("runPreflight", () => {
  it("reports every check ok against a fully-configured database", async () => {
    stub(HEALTHY);
    const checks = await runPreflight(conn);
    expect(checks.every((c) => c.status === "ok")).toBe(true);
    expect(worstStatus(checks)).toBe("ok");
    expect(checks.map((c) => c.id)).toEqual([
      "connect",
      "version",
      "pg_stat_statements",
      "pg_stat_statements.track",
      "track_io_timing",
      "visibility",
      "explain",
    ]);
  });

  it("fails when the extension is missing, with remediation", async () => {
    stub({ ...HEALTHY, "FROM pg_extension": [] });
    const checks = await runPreflight(conn);
    const c = checks.find((c) => c.id === "pg_stat_statements");
    expect(c?.status).toBe("fail");
    expect(c?.remediation).toContain("CREATE EXTENSION");
    expect(worstStatus(checks)).toBe("fail");
  });

  it("fails when tracking is set to none", async () => {
    stub({ ...HEALTHY, "pg_stat_statements.track": [{ v: "none" }] });
    const checks = await runPreflight(conn);
    expect(checks.find((c) => c.id === "pg_stat_statements.track")?.status).toBe("fail");
  });

  it("warns (not fails) when track_io_timing is off", async () => {
    stub({ ...HEALTHY, track_io_timing: [{ v: "off" }] });
    const checks = await runPreflight(conn);
    const c = checks.find((c) => c.id === "track_io_timing");
    expect(c?.status).toBe("warn");
    expect(worstStatus(checks)).toBe("warn"); // warn doesn't escalate to fail
  });

  it("warns when the role lacks pg_monitor and isn't superuser", async () => {
    stub({ ...HEALTHY, pg_auth_members: [{ is_super: false, has_monitor: false }] });
    const checks = await runPreflight(conn);
    expect(checks.find((c) => c.id === "visibility")?.status).toBe("warn");
  });

  it("isolates one failing check from the rest (a thrown query doesn't abort the checklist)", async () => {
    mockQuery.mockImplementation(async (_conn, sql: string) => {
      if (sql.includes("pg_extension")) throw new Error("permission denied for pg_extension");
      for (const [key, val] of Object.entries(HEALTHY)) if (sql.includes(key)) return val as never;
      return [] as never;
    });
    const checks = await runPreflight(conn);
    expect(checks.find((c) => c.id === "pg_stat_statements")?.status).toBe("fail");
    expect(checks.find((c) => c.id === "connect")?.status).toBe("ok"); // unaffected
    expect(checks.find((c) => c.id === "explain")?.status).toBe("ok"); // unaffected
  });
});

describe("formatPreflight", () => {
  it("renders one line per check with remediation indented beneath failures", () => {
    const text = formatPreflight("prod", [
      { id: "connect", status: "ok", summary: "connected" },
      { id: "pg_stat_statements", status: "fail", summary: "missing", remediation: "install it" },
    ]);
    expect(text).toContain("prod:");
    expect(text).toContain("✓ connect: connected");
    expect(text).toContain("✗ pg_stat_statements: missing");
    expect(text).toContain("→ install it");
  });
});
