export type Severity = "error" | "warn" | "info";

export interface Diagnostic {
  code: string;
  domain: string;
  severity: Severity;
  title: string;
  detail: string;
  cause: string;
  remediation: { summary: string; steps?: string[]; commands?: { label?: string; sql?: string; shell?: string }[] };
  docsUrl?: string;
  location?: { relation?: string; nodeType?: string };
}

export interface NodeMetrics {
  totalRows?: number;
  inclusiveMs?: number;
  selfMs?: number;
  pctOfTotal?: number;
  estimateFactor?: number;
  estimateDirection?: "over" | "under" | "accurate";
  cacheHitRatio?: number | null;
  filterDiscardRatio?: number;
  lossyRatio?: number;
}

export interface WorkerStat {
  number: number;
  actualRows?: number;
  actualLoops?: number;
  actualStartupTime?: number;
  actualTotalTime?: number;
}

export interface PlanNode {
  id: number;
  nodeType: string;
  parentRelationship?: string;
  subplanName?: string;
  relationName?: string;
  schema?: string;
  alias?: string;
  indexName?: string;
  planRows: number;
  planWidth?: number;
  startupCost?: number;
  totalCost?: number;
  actualRows?: number;
  actualLoops?: number;
  actualStartupTime?: number;
  actualTotalTime?: number;
  filter?: string;
  rowsRemovedByFilter?: number;
  indexCond?: string;
  recheckCond?: string;
  rowsRemovedByIndexRecheck?: number;
  heapFetches?: number;
  hashCond?: string;
  joinType?: string;
  joinFilter?: string;
  rowsRemovedByJoinFilter?: number;
  output?: string[];
  sortMethod?: string;
  sortSpaceType?: string;
  sortSpaceUsed?: number;
  sortKey?: string[];
  hashBuckets?: number;
  hashBatches?: number;
  peakMemoryUsage?: number;
  diskUsage?: number;
  exactHeapBlocks?: number;
  lossyHeapBlocks?: number;
  sharedHitBlocks?: number;
  sharedReadBlocks?: number;
  sharedDirtiedBlocks?: number;
  sharedWrittenBlocks?: number;
  localHitBlocks?: number;
  localReadBlocks?: number;
  tempReadBlocks?: number;
  tempWrittenBlocks?: number;
  ioReadTime?: number;
  ioWriteTime?: number;
  workersPlanned?: number;
  workersLaunched?: number;
  workers?: WorkerStat[];
  walRecords?: number;
  walBytes?: number;
  walFpi?: number;
  metrics: NodeMetrics;
  children: PlanNode[];
}

export interface TriggerInfo {
  name?: string;
  relation?: string;
  calls?: number;
  time?: number;
}
export interface JitInfo {
  functions?: number;
  timing?: { total?: number; generation?: number; inlining?: number; optimization?: number; emission?: number };
}

export interface StatGroup {
  key: string;
  count: number;
  selfMs: number;
  pctOfTotal: number;
}
export interface PlanStats {
  byNodeType: StatGroup[];
  byRelation: StatGroup[];
  byIndex: StatGroup[];
}

export interface Report {
  schemaVersion: number;
  verdict: string;
  worstSeverity: Severity | null;
  summary: { planningTimeMs: number | null; executionTimeMs: number | null; serializationTimeMs?: number | null; hasAnalyze: boolean; hasBuffers: boolean; nodeCount: number; findings: Record<Severity, number> };
  diagnostics: Diagnostic[];
  bottlenecks: { id: number; label: string; selfMs: number | null; pctOfTotal: number | null }[];
  stats?: PlanStats;
  triggers?: TriggerInfo[];
  jit?: JitInfo | null;
  settings?: Record<string, string> | null;
  plan: PlanNode;
  server?: { major: number; omitted: string[] };
  runId?: string;
}

export interface RunSummary {
  id: string;
  createdAt: number;
  kind: "analyze" | "run";
  verdict: string;
  worstSeverity: Severity | null;
  execMs: number | null;
  counts: Record<Severity, number>;
  starred: boolean;
}

export interface LiveLockSession {
  pid: number;
  user: string | null;
  state: string | null;
  waitEvent: string | null;
  ageSeconds: number | null;
  query: string | null;
  blockedBy: number[];
}
export interface LiveLocks {
  sessions: LiveLockSession[];
  blocked: LiveLockSession[];
  capturedAt: number;
}

export interface SigDelta {
  signature: string;
  beforeMs: number;
  afterMs: number;
  deltaMs: number;
  deltaPct: number | null;
}
export interface DiffResult {
  beforeMs?: number;
  afterMs?: number;
  execDeltaMs?: number;
  execDeltaPct?: number;
  regressed: SigDelta[];
  improved: SigDelta[];
  added: SigDelta[];
  removed: SigDelta[];
  newFindings: Diagnostic[];
  resolvedFindings: Diagnostic[];
  /** Full trees for the side-by-side view (present when the server supports it). */
  beforePlan?: PlanNode;
  afterPlan?: PlanNode;
}

export interface ScriptUnit {
  label: string;
  status: "analyzed" | "skipped" | "error";
  loopNote: string | null;
  report: Report | null;
  reason: string | null;
  errorCode: string | null;
}
export interface ScriptAnalysis {
  executed: false;
  serverMajor: number | null;
  units: ScriptUnit[];
}

export interface RelationStat {
  relation: string;
  estRows: number | null;
  totalBytes: number | null;
  indexes: string[];
  lastAnalyze: string | null;
  lastAutoanalyze: string | null;
}

export interface ConnectionPublic {
  id: string;
  name: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  sslmode?: string;
  hasPassword: boolean;
  /** Where the saved password lives (absent when no password is stored). */
  passwordStorage?: "keychain" | "file";
}

export interface Settings {
  thresholds: Record<string, number>;
  rules: Record<string, { enabled?: boolean; severity?: Severity }>;
}

export interface AuthUser {
  username: string;
  role: "admin" | "readonly" | string;
}

export interface ApiError {
  code: string;
  title: string;
  detail?: string;
  remediation?: { summary?: string };
  /** Present on query errors: 1-based char offset of the problem in the SQL. */
  meta?: { position?: number; [k: string]: unknown };
}

export interface TableInfo {
  schema: string;
  name: string;
  columns: string[];
}

export interface TopQuery {
  queryid: string;
  normalizedSql: string;
  calls: number;
  totalExecMs: number;
  meanExecMs: number | null;
  rows: number;
  cacheHitRatio: number | null;
  lastSeen: number;
  latestVerdict: string | null;
  latestWorstSeverity: Severity | null;
}

export interface QueryStatsSample {
  bucketTs: number;
  dCalls: number;
  dTotalExecMs: number;
  meanExecMs: number | null;
  dRows: number;
  cacheHitRatio: number | null;
}

export interface MonitorFingerprint {
  queryid: string;
  normalizedSql: string;
  firstSeen: number;
  lastSeen: number;
  latestVerdict: string | null;
  latestWorstSeverity: Severity | null;
  planSource: "cost-only" | "auto_explain" | null;
  planSignature: string | null;
  lastCaptured: number | null;
  report: Report | null;
}

export interface RegressionEvent {
  id: number;
  queryid: string;
  ts: number;
  kind: "plan_shape" | "new_finding" | "slower";
  detail: string;
}

export type AlertRuleType =
  | "cache_hit_low"
  | "deadlocks"
  | "db_unreachable"
  | "regression"
  | "query_severity"
  | "connection_saturation"
  | "idle_in_tx_age";

export interface AlertRule {
  id: string;
  type: AlertRuleType;
  params: Record<string, number | string>;
  channelIds: string[];
  enabled: boolean;
}

export interface AlertChannel {
  id: string;
  type: "webhook" | "slack" | "smtp" | "alertmanager";
  name: string;
  config: Record<string, unknown>;
}

export interface AlertDelivery {
  id: number;
  ruleId: string;
  subject: string | null;
  channelId: string;
  ts: number;
  status: string;
  httpStatus: number | null;
  error: string | null;
}

export interface ProjectInfo {
  id: string;
  name: string;
  lastTickTs: number | null;
  lastError: string | null;
}

export interface DbHealthSample {
  bucketTs: number;
  numbackends: number;
  dXactCommit: number;
  dXactRollback: number;
  dDeadlocks: number;
  dTupReturned: number;
  dTupFetched: number;
  dTupInserted: number;
  dTupUpdated: number;
  dTupDeleted: number;
  dTempBytes: number;
  cacheHitRatio: number | null;
  maxConnections: number | null;
  idleInTxMaxAgeS: number | null;
  longestTxnAgeS: number | null;
}

export interface WaitCountSample {
  waitEventType: string;
  waitEvent: string;
  n: number;
}

// ── auth ──────────────────────────────────────────────────────────────────────
// The server mints a per-session bearer token and hands it over in the URL
// fragment (e.g. http://localhost:4173/#token=…). Capture it once, keep it in
// localStorage, and strip it from the address bar.
const TOKEN_KEY = "pgexplain.token";

function initToken(): string | null {
  const m = /(?:^#|&)token=([A-Za-z0-9]+)/.exec(window.location.hash);
  if (m?.[1]) {
    localStorage.setItem(TOKEN_KEY, m[1]);
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  return localStorage.getItem(TOKEN_KEY);
}

const token = initToken();

function withAuth(init?: RequestInit): RequestInit {
  return {
    ...init,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init?.headers },
  };
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, withAuth(init));
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw (json.error ?? { code: "PGX_ERROR", title: `Request failed (${res.status})` }) as ApiError;
  return json as T;
}

const jsonInit = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Append `?project=` / `&project=` to a monitor URL when a project is selected. */
const withProject = (url: string, project?: string): string =>
  project ? `${url}${url.includes("?") ? "&" : "?"}project=${encodeURIComponent(project)}` : url;

export const api = {
  meta: () => call<{ version: string; node: string }>("/api/meta"),
  settings: () => call<Settings>("/api/settings"),
  saveSettings: (body: Partial<Settings>) => call<Settings>("/api/settings", { ...jsonInit(body), method: "PUT" }),
  analyze: (plan: string, sql?: string) => call<Report>("/api/analyze", jsonInit({ plan, sql })),
  run: (body: { connection?: Record<string, unknown>; connectionId?: string; sql: string }) => call<Report>("/api/run", jsonInit(body)),
  analyzeSql: (body: { connection?: Record<string, unknown>; connectionId?: string; sql: string }) => call<ScriptAnalysis>("/api/analyze-sql", jsonInit(body)),
  schema: (body: { connection?: Record<string, unknown>; connectionId?: string; relations: string[] }) =>
    call<{ relations: RelationStat[] }>("/api/schema", jsonInit(body)),
  catalog: (body: { connection?: Record<string, unknown>; connectionId?: string }) =>
    call<{ tables: TableInfo[] }>("/api/catalog", jsonInit(body)),
  connections: () => call<{ connections: ConnectionPublic[] }>("/api/connections"),
  createConnection: (body: Record<string, unknown>) => call<ConnectionPublic>("/api/connections", jsonInit(body)),
  deleteConnection: (id: string) => call(`/api/connections/${id}`, { method: "DELETE" }),
  history: () => call<{ runs: RunSummary[] }>("/api/history"),
  getRun: (id: string) => call<RunSummary & { report: Report }>(`/api/history/${id}`),
  deleteRun: (id: string) => call(`/api/history/${id}`, { method: "DELETE" }),
  liveLocks: (body: { connection?: Record<string, unknown>; connectionId?: string }) => call<LiveLocks>("/api/locks/live", jsonInit(body)),
  diff: (beforeId: string, afterId: string) => call<DiffResult>("/api/diff", jsonInit({ beforeId, afterId })),
  monitor: {
    projects: () => call<{ projects: ProjectInfo[] }>("/api/monitor/projects"),
    top: (windowS: number, limit = 50, project?: string) =>
      call<{ queries: TopQuery[] }>(
        withProject(`/api/monitor/top?window=${windowS}&limit=${limit}`, project),
      ),
    health: (windowS: number, project?: string) =>
      call<{ samples: DbHealthSample[] }>(withProject(`/api/monitor/health?window=${windowS}`, project)),
    activity: (windowS: number, project?: string) =>
      call<{ waitCounts: WaitCountSample[] }>(
        withProject(`/api/monitor/activity?window=${windowS}`, project),
      ),
    events: (windowS: number, project?: string) =>
      call<{ events: RegressionEvent[] }>(withProject(`/api/monitor/events?window=${windowS}`, project)),
    listRules: (project?: string) =>
      call<{ rules: AlertRule[] }>(withProject("/api/monitor/alerts/rules", project)),
    saveRule: (rule: AlertRule, project?: string) =>
      call<AlertRule>(withProject("/api/monitor/alerts/rules", project), {
        ...jsonInit(rule),
        method: "PUT",
      }),
    deleteRule: (id: string, project?: string) =>
      call(withProject(`/api/monitor/alerts/rules/${encodeURIComponent(id)}`, project), {
        method: "DELETE",
      }),
    listChannels: (project?: string) =>
      call<{ channels: AlertChannel[] }>(withProject("/api/monitor/alerts/channels", project)),
    saveChannel: (ch: AlertChannel, project?: string) =>
      call<AlertChannel>(withProject("/api/monitor/alerts/channels", project), {
        ...jsonInit(ch),
        method: "PUT",
      }),
    deleteChannel: (id: string, project?: string) =>
      call(withProject(`/api/monitor/alerts/channels/${encodeURIComponent(id)}`, project), {
        method: "DELETE",
      }),
    testChannel: (id: string, project?: string) =>
      call<{ ok: boolean; httpStatus: number | null; error?: string }>(
        withProject(`/api/monitor/alerts/channels/${encodeURIComponent(id)}/test`, project),
        { method: "POST" },
      ),
    deliveries: (windowS: number, project?: string) =>
      call<{ deliveries: AlertDelivery[] }>(
        withProject(`/api/monitor/alerts/deliveries?window=${windowS}`, project),
      ),
    fingerprint: (queryid: string, windowS: number, project?: string) =>
      call<{ fingerprint: MonitorFingerprint; samples: QueryStatsSample[] }>(
        withProject(`/api/monitor/fingerprints/${encodeURIComponent(queryid)}?window=${windowS}`, project),
      ),
  },
  auth: {
    // /api/auth/me distinguishes the three states by status: 404 (route doesn't
    // exist — local/token mode), 401 (team mode, not logged in), 200 (logged in).
    me: () => call<AuthUser>("/api/auth/me"),
    login: (username: string, password: string) =>
      call<AuthUser>("/api/auth/login", jsonInit({ username, password })),
    logout: () => call<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  },
  export: async (runId: string, format: "markdown" | "html" | "text"): Promise<string> => {
    const res = await fetch("/api/export", withAuth(jsonInit({ runId, format })));
    if (!res.ok) throw ((await res.json().catch(() => ({}))).error ?? { code: "PGX_ERROR", title: "Export failed" }) as ApiError;
    return res.text();
  },
};

