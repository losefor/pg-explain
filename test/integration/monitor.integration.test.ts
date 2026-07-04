import { createServer } from "node:http";
import pg from "pg";
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../src/config.ts";
import { AppError } from "../../src/diagnostics/diagnostic.ts";
import { createCollector, runCollector } from "../../src/monitor/collector.ts";
import { extensionPresent, serverVersionNum } from "../../src/monitor/pgss.ts";
import { DEFAULT_SAMPLING } from "../../src/monitor/sampling.ts";
import { openMonitorStore } from "../../src/server/store/monitor.ts";

const VERSION = process.env.PGEXPLAIN_IT_PG_VERSIONS?.split(",")[0]?.trim() ?? "16";

describe(`monitor collector against PostgreSQL ${VERSION}`, () => {
  let container: StartedTestContainer;
  let dsn: string; // db WITH pg_stat_statements
  let plainDsn: string; // db WITHOUT the extension

  beforeAll(async () => {
    container = await new GenericContainer(`postgres:${VERSION}-alpine`)
      .withEnvironment({ POSTGRES_USER: "test", POSTGRES_PASSWORD: "test", POSTGRES_DB: "test" })
      .withCommand(["postgres", "-c", "shared_preload_libraries=pg_stat_statements"])
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .start();
    const base = `postgres://test:test@${container.getHost()}:${container.getMappedPort(5432)}`;
    dsn = `${base}/test`;
    plainDsn = `${base}/plain`;

    const setup = new pg.Client({ connectionString: dsn });
    await setup.connect();
    await setup.query("CREATE EXTENSION pg_stat_statements");
    await setup.query("CREATE TABLE widget (id int primary key, name text)");
    await setup.query("INSERT INTO widget SELECT g, 'w' FROM generate_series(1, 200) g");
    await setup.query("CREATE DATABASE plain"); // no extension here
    await setup.end();
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  });

  it("records per-query deltas across two ticks", async () => {
    const conn = { dsn, connectTimeoutMs: 10_000 };
    const store = openMonitorStore(":memory:");
    const projectId = store.resolveProject("default");
    const versionNum = await serverVersionNum(conn);
    const collector = createCollector({
      conn,
      store,
      projectId,
      projectName: "default",
      versionNum,
      dbname: "test",
      config: DEFAULT_CONFIG,
      sampling: DEFAULT_SAMPLING,
    });

    const client = new pg.Client({ connectionString: dsn });
    await client.connect();
    // Warm the fingerprint before baseline — a query first seen after the baseline
    // tick is only baselined (no delta until the following interval), by design.
    await client.query("SELECT count(*) FROM widget WHERE id = $1", [0]);

    await collector.tick(1000); // baseline (widget fingerprint now known)

    // More activity between the two snapshots → this is what becomes the delta.
    for (let i = 1; i <= 5; i++)
      await client.query("SELECT count(*) FROM widget WHERE id = $1", [i]);
    const before = (await client.query("SELECT count(*)::int AS n FROM widget")).rows[0]?.n;

    await collector.tick(2000); // deltas + cost-only plan capture

    const top = store.topQueries(projectId, 0);
    expect(top.length).toBeGreaterThan(0);
    // Our widget query should be present with real call/timing deltas.
    const widget = top.find((q) => q.normalizedSql.includes("widget"));
    expect(widget).toBeDefined();
    expect(widget?.calls ?? 0).toBeGreaterThanOrEqual(5);
    expect(widget?.totalExecMs ?? -1).toBeGreaterThanOrEqual(0);

    // Phase 2: the fingerprint was cost-only-EXPLAINed (GENERIC_PLAN on PG16+) and
    // analyzed — a report with a plan tree exists — WITHOUT executing the query.
    const fp = store.getFingerprint(projectId, widget?.queryid ?? "");
    expect(fp?.planSource).toBe("cost-only");
    expect(fp?.report).toBeTruthy();
    expect((fp?.report as { plan?: unknown })?.plan).toBeTruthy();
    const after = (await client.query("SELECT count(*)::int AS n FROM widget")).rows[0]?.n;
    expect(after).toBe(before); // nothing executed
    await client.end();
    store.close();
  }, 60_000);

  it("emits a plan-shape regression event when an index appears", async () => {
    const conn = { dsn, connectTimeoutMs: 10_000 };
    const store = openMonitorStore(":memory:");
    const projectId = store.resolveProject("default");
    const versionNum = await serverVersionNum(conn);
    const collector = createCollector({
      conn,
      store,
      projectId,
      projectName: "default",
      versionNum,
      dbname: "test",
      config: DEFAULT_CONFIG,
      // small cooldown so the second capture isn't suppressed
      sampling: { maxPerTick: 5, cooldownMs: 0, topN: 20 },
    });

    // A webhook receiver + a regression rule → the plan-shape flip must also fire an alert.
    const received: string[] = [];
    const hookServer = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        received.push(body);
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
    const hookPort = (hookServer.address() as { port: number }).port;
    store.upsertChannel(projectId, {
      id: "c1",
      type: "webhook",
      name: "test",
      config: { url: `http://127.0.0.1:${hookPort}/hook`, secret: "s3cret" },
    });
    store.upsertRule(projectId, {
      id: "r1",
      type: "regression",
      params: {},
      channelIds: ["c1"],
      enabled: true,
    });

    const client = new pg.Client({ connectionString: dsn });
    await client.connect();
    // A selective table (distinct names) so an index genuinely flips the plan
    // shape for an equality — unlike `widget`, whose name is constant.
    await client.query("CREATE TABLE reg (id int primary key, name text)");
    await client.query("INSERT INTO reg SELECT g, 'n' || g FROM generate_series(1, 5000) g");
    await client.query("ANALYZE reg");

    const q = "SELECT * FROM reg WHERE name = $1";
    await client.query(q, ["n1"]);
    await collector.tick(1000); // baseline
    await client.query(q, ["n1"]);
    await collector.tick(2000); // first capture (seq scan, no index) — no event yet

    // Add the index → the generic plan for the equality now uses it → shape changes.
    await client.query("CREATE INDEX reg_name ON reg(name)");
    await client.query("ANALYZE reg");
    await client.query(q, ["n1"]);
    await collector.tick(3000); // re-capture → plan shape changed → regression → alert

    const events = store.listEvents(projectId, 0);
    expect(events.some((e) => e.kind === "plan_shape")).toBe(true);

    // The regression alert fired and delivered to the webhook.
    const deliveries = store.listDeliveries(projectId, 0);
    expect(deliveries.some((d) => d.status === "ok")).toBe(true);
    expect(received.some((b) => JSON.parse(b).rule === "regression")).toBe(true);

    await client.query("DROP TABLE reg");
    await client.end();
    await new Promise<void>((r) => hookServer.close(() => r()));
    store.close();
  }, 60_000);

  it("throws PGX_PG_STAT_STATEMENTS_MISSING when the extension is absent", async () => {
    const conn = { dsn: plainDsn, connectTimeoutMs: 10_000 };
    expect(await extensionPresent(conn)).toBe(false);
    const store = openMonitorStore(":memory:");
    await expect(
      runCollector({
        conn,
        store,
        projectName: "default",
        intervalMs: 10,
        once: true,
        retentionMs: 1_000_000,
      }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof AppError && e.diagnostic.code === "PGX_PG_STAT_STATEMENTS_MISSING",
    );
    store.close();
  }, 60_000);
});
