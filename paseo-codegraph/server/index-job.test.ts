import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { checkoutRoot } from "./cli";
import { jobFor, planJob, startJob } from "./index-job";
import { clearIndexStatusCache, workspaceIndex } from "./index-status";

const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const originalPath = process.env.PATH;
const staleJson = readFileSync(new URL("../shared/fixtures/status-stale.json", import.meta.url), "utf8");
const freshJson = readFileSync(new URL("../shared/fixtures/status-fresh.json", import.meta.url), "utf8");
let base: string;

function git(cwd: string, ...args: string[]): void {
  execFileSync(realGit, ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, stdio: "ignore" });
}

function repo(name: string, indexed: boolean): string {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  if (indexed) index(dir);
  return dir;
}

function index(dir: string): void {
  mkdirSync(join(dir, ".codegraph"), { recursive: true });
  writeFileSync(join(dir, ".codegraph", "codegraph.db"), "");
}

function worktree(main: string): string {
  const tree = join(base, "worktrees", "feature");
  git(main, "worktree", "add", "-q", "-b", "feature", tree);
  return tree;
}

/** a PATH holding git and a codegraph stub running `script` */
function stubCodegraph(script: string): void {
  const bin = mkdtempSync(join(base, "bin-"));
  symlinkSync(realGit, join(bin, "git"));
  writeFileSync(join(bin, "codegraph"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, "codegraph"), 0o755);
  process.env.PATH = `${bin}:/bin:/usr/bin`;
}

function statusPrints(json: string): void {
  const file = join(base, "status.json");
  writeFileSync(file, json);
  stubCodegraph(`[ "$1 $2" = "status --json" ] && [ -d "$3" ] && [ $# -eq 3 ] || { echo "error: unexpected arguments $*" >&2; exit 2; }\ncat '${file}'`);
}

async function waitForJob(root: string) {
  for (let i = 0; i < 100; i += 1) {
    const job = await jobFor(root);
    if (job?.finishedAt) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("job never finished");
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "codegraph-job-")));
  clearIndexStatusCache();
});

afterEach(() => {
  process.env.PATH = originalPath;
  rmSync(base, { recursive: true, force: true });
});

describe("checkoutRoot", () => {
  test("a worktree outside the repository belongs to the main checkout", async () => {
    const main = repo("main", false);
    expect(await checkoutRoot(worktree(main))).toBe(main);
  });

  test("a subfolder belongs to its repository", async () => {
    const main = repo("main", false);
    mkdirSync(join(main, "src", "deep"), { recursive: true });
    expect(await checkoutRoot(join(main, "src", "deep"))).toBe(main);
  });

  test("a folder outside git has none", async () => {
    mkdirSync(join(base, "loose"));
    expect(await checkoutRoot(join(base, "loose"))).toBeNull();
  });
});

describe("planJob", () => {
  test("refuses to init a folder outside git", async () => {
    mkdirSync(join(base, "loose"));
    const plan = await planJob("init", join(base, "loose"));
    expect(plan).toEqual({ ok: false, reason: expect.stringContaining("is not inside a git project") });
  });

  test("an init from a worktree indexes the main checkout, which serves every worktree", async () => {
    const main = repo("main", false);
    expect(await planJob("init", worktree(main))).toEqual({ ok: true, root: main });
  });

  test("an init from a subfolder indexes the repository root", async () => {
    const main = repo("main", false);
    mkdirSync(join(main, "pkg"));
    expect(await planJob("init", join(main, "pkg"))).toEqual({ ok: true, root: main });
  });

  test("refuses to init a project that already has an index, including through its main checkout", async () => {
    const main = repo("main", true);
    expect((await planJob("init", main)).ok).toBe(false);
    expect((await planJob("init", worktree(main))).ok).toBe(false);
  });

  test("a sync needs an index, and from a worktree syncs the main checkout's", async () => {
    const plain = repo("plain", false);
    expect(await planJob("sync", plain)).toEqual({ ok: false, reason: expect.stringContaining("no CodeGraph index") });
    const main = repo("main", true);
    expect(await planJob("sync", worktree(main))).toEqual({ ok: true, root: main });
  });
});

describe("workspaceIndex", () => {
  test("a folder outside git with no index says nothing", async () => {
    mkdirSync(join(base, "loose"));
    statusPrints(freshJson);
    expect(await workspaceIndex(join(base, "loose"))).toBeNull();
  });

  test("a git project with no index is not indexed and targets its checkout without calling codegraph", async () => {
    const main = repo("main", false);
    stubCodegraph("exit 7");
    const entry = await workspaceIndex(worktree(main));
    expect(entry).toMatchObject({ state: "not-indexed", indexRoot: null, target: main, servedFromMain: false });
  });

  test("a worktree served from the main checkout's index reports that index's state", async () => {
    const main = repo("main", true);
    statusPrints(staleJson);
    const entry = await workspaceIndex(worktree(main));
    expect(entry).toMatchObject({ state: "stale", indexRoot: main, target: main, servedFromMain: true, pendingFiles: 2 });
  });

  test("the main checkout itself is not served from main", async () => {
    const main = repo("main", true);
    statusPrints(freshJson);
    expect(await workspaceIndex(main)).toMatchObject({ state: "fresh", servedFromMain: false, lastIndexed: "2026-11-26T08:05:58.447Z" });
  });

  test("a failing CLI is an error with its message, not a silent fresh", async () => {
    const main = repo("main", true);
    stubCodegraph("echo 'database is locked' >&2; exit 1");
    expect(await workspaceIndex(main)).toMatchObject({ state: "error", reasons: ["codegraph status: database is locked"] });
  });

  test("an index database that the CLI calls uninitialized is an error", async () => {
    const main = repo("main", true);
    statusPrints('{"initialized":false,"projectPath":"/x","lastIndexed":null}');
    expect((await workspaceIndex(main))?.state).toBe("error");
  });

  test("the status is cached per root until forced", async () => {
    const main = repo("main", true);
    statusPrints(freshJson);
    expect((await workspaceIndex(main))?.state).toBe("fresh");
    statusPrints(staleJson);
    expect((await workspaceIndex(main))?.state).toBe("fresh");
    expect((await workspaceIndex(main, true))?.state).toBe("stale");
  });
});

describe("startJob", () => {
  test("runs init detached with its output in a log, then reports the new index", async () => {
    const main = repo("main", false);
    const tree = worktree(main);
    const statusFile = join(base, "status.json");
    writeFileSync(statusFile, freshJson);
    // the stub plays init (creates the index) and status (prints the fixture)
    stubCodegraph(`if [ "$1" = init ]; then echo "Indexing $3"; mkdir -p "$3/.codegraph"; : > "$3/.codegraph/codegraph.db"; echo Done; elif [ "$1 $2 $3" = "status --json ${main}" ]; then cat '${statusFile}'; else exit 2; fi`);
    expect((await workspaceIndex(tree))?.state).toBe("not-indexed");
    const started = await startJob("init", tree);
    if (!started.ok) throw new Error(started.reason);
    expect(started.job).toMatchObject({ kind: "init", root: main, finishedAt: null });
    const done = await waitForJob(main);
    expect(done).toMatchObject({ exitCode: 0, lastLine: "Done" });
    expect(readFileSync(done.logPath, "utf8")).toContain(`$ codegraph init -y ${main}\nIndexing ${main}`);
    expect(await workspaceIndex(tree)).toMatchObject({ state: "fresh", indexRoot: main, servedFromMain: true });
  });

  test("a failed init shows as an error that names the log", async () => {
    const main = repo("main", false);
    stubCodegraph("echo boom; exit 3");
    const started = await startJob("init", main);
    if (!started.ok) throw new Error(started.reason);
    const done = await waitForJob(main);
    expect(done.exitCode).toBe(3);
    const entry = await workspaceIndex(main);
    expect(entry).toMatchObject({ state: "error", reasons: [expect.stringContaining(done.logPath)] });
  });

  test("a workspace reached through a symlink still sees the finished job and its new index", async () => {
    const main = repo("main", false);
    const link = join(base, "link");
    symlinkSync(main, link);
    const statusFile = join(base, "status.json");
    writeFileSync(statusFile, freshJson);
    stubCodegraph(`if [ "$1" = init ]; then mkdir -p "$3/.codegraph"; : > "$3/.codegraph/codegraph.db"; echo Done; else cat '${statusFile}'; fi`);
    const started = await startJob("init", link);
    if (!started.ok) throw new Error(started.reason);
    await waitForJob(main);
    const entry = await workspaceIndex(link);
    expect(entry).toMatchObject({ state: "fresh", indexRoot: link, job: { kind: "init", exitCode: 0 } });
    expect((await planJob("sync", link)).ok).toBe(true);
  });

  test("refuses a second job for the same root while one runs", async () => {
    const main = repo("main", true);
    stubCodegraph("sleep 1");
    const first = await startJob("sync", main);
    expect(first.ok).toBe(true);
    expect(await startJob("sync", main)).toEqual({ ok: false, reason: expect.stringContaining("already working") });
    expect((await workspaceIndex(main))?.state).toBe("indexing");
    await waitForJob(main);
  });
});
