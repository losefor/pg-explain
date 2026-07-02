#!/usr/bin/env node
// Auto-generates one changeset from Conventional-Commit-shaped commits since
// the last release, when main has zero pending changesets. Run by release.yml
// on every push to main, before changesets/action decides version-vs-publish.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CHANGESET_DIR = ".changeset";
const PACKAGE_NAME = "pgexplain";
const TAG_GLOB = "pgexplain@*";

const RS = "\x1e"; // record separator between commits
const FS = "\x1f"; // field separator between sha/subject/body

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function findSinceRef() {
  try {
    // Most recent `changeset publish` tag on this line of history.
    return git(["describe", "--tags", "--match", TAG_GLOB, "--abbrev=0"]);
  } catch {
    // No release tag yet — falls back to the repo root so the very first run
    // has a real boundary. Fires at most once: the first successful
    // `changeset publish` creates a pgexplain@x.y.z tag and this is never hit again.
    return git(["rev-list", "--max-parents=0", "HEAD"]).split("\n")[0];
  }
}

function hasPendingChangesets() {
  if (!existsSync(CHANGESET_DIR)) return false;
  return readdirSync(CHANGESET_DIR).some(
    (f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md",
  );
}

// Conventional Commits: type(scope)!: description
const COMMIT_RE = /^(\w+)(\([\w-]+\))?(!)?:\s(.+)$/;
const BUMP_RANK = { patch: 1, minor: 2, major: 3 };

export function classifyCommit(subject, body = "") {
  const m = COMMIT_RE.exec(subject.trim());
  if (!m) return null; // not conventional -> not counted at all
  const [, type, , bang] = m;
  const breaking = Boolean(bang) || /^BREAKING[ -]CHANGE:/m.test(body);
  if (breaking) return { bump: "major" };
  if (type === "feat") return { bump: "minor" };
  if (type === "fix" || type === "perf") return { bump: "patch" };
  return null; // chore/docs/ci/test/style/refactor/... -> non-qualifying
}

function collectCommits(since) {
  const raw = git([
    "log",
    `${since}..HEAD`,
    "--no-merges",
    `--pretty=format:%H${FS}%s${FS}%b${RS}`,
  ]);
  if (!raw) return [];
  return raw
    .split(RS)
    .map((rec) => rec.replace(/^\n/, ""))
    .filter(Boolean)
    .map((rec) => {
      const [sha, subject, body] = rec.split(FS);
      return { sha, subject, body: body ?? "" };
    });
}

function run({ dryRun }) {
  if (hasPendingChangesets()) {
    console.log("auto-changeset: pending changeset(s) already exist — skipping.");
    return;
  }

  const since = findSinceRef();
  const commits = collectCommits(since);
  if (commits.length === 0) {
    console.log(`auto-changeset: no commits since ${since} — skipping.`);
    return;
  }

  const qualifying = [];
  let bump = null;
  for (const c of commits) {
    const result = classifyCommit(c.subject, c.body);
    if (!result) continue;
    qualifying.push(c);
    if (!bump || BUMP_RANK[result.bump] > BUMP_RANK[bump]) bump = result.bump;
  }

  if (!bump) {
    console.log(
      `auto-changeset: ${commits.length} commit(s) since ${since}, none are feat/fix/perf/breaking — skipping.`,
    );
    return;
  }

  const bullets = qualifying.map((c) => `- ${c.subject}`).join("\n");
  const content = `---\n"${PACKAGE_NAME}": ${bump}\n---\n\n${bullets}\n`;
  const shortSha = git(["rev-parse", "--short", "HEAD"]);
  const filePath = join(CHANGESET_DIR, `auto-${shortSha}.md`);

  if (dryRun) {
    console.log(`--- would write ${filePath} ---\n${content}`);
    return;
  }
  writeFileSync(filePath, content);
  console.log(
    `auto-changeset: wrote ${filePath} (bump: ${bump}, ${qualifying.length}/${commits.length} qualifying commits).`,
  );
}

// --- self-check: one runnable check for the classifier, ponytail-style,
// no new vitest project/config needed for a script outside src/. ---
function selfCheck() {
  const cases = [
    ["feat(cli): add locks command", "", "minor"],
    ["fix(core): correct row estimate", "", "patch"],
    ["perf(parser): speed up json parse", "", "patch"],
    ["feat!: drop node 18 support", "", "major"],
    ["feat(api): new endpoint", "BREAKING CHANGE: removes old endpoint", "major"],
    ["chore: bump deps", "", null],
    ["docs: fix typo", "", null],
    ["Merge pull request #4 from foo/bar", "", null],
    ["not a conventional commit", "", null],
  ];
  let failed = 0;
  for (const [subject, body, expected] of cases) {
    const got = classifyCommit(subject, body)?.bump ?? null;
    if (got !== expected) {
      failed++;
      console.error(`FAIL: "${subject}" -> expected ${expected}, got ${got}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log(`auto-changeset self-check: ${cases.length} cases passed.`);
}

const args = process.argv.slice(2);
if (args.includes("--self-check")) selfCheck();
else run({ dryRun: args.includes("--dry-run") });
