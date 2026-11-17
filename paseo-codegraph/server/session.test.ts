import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineAgentTool, type PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import type { ImpactReport } from "../shared/codegraph";
import { resolveIndexRoot } from "./cli";
import { formatImpact } from "./diff-impact";
import { createSessionOpen } from "./session";

const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const originalPath = process.env.PATH;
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

/** a PATH holding git and, optionally, a codegraph stub exiting with `code` */
function usePath(codegraphExit: number | null): void {
  const bin = mkdtempSync(join(base, "bin-"));
  symlinkSync(realGit, join(bin, "git"));
  if (codegraphExit !== null) {
    writeFileSync(join(bin, "codegraph"), `#!/bin/sh\nexit ${codegraphExit}\n`);
    chmodSync(join(bin, "codegraph"), 0o755);
  }
  process.env.PATH = bin;
}

const otherTool = defineAgentTool({ name: "other_tool", description: "x", input: z.object({}), execute: () => ({}) });

function request(cwd: string, overrides: Partial<PluginSessionOpenRequest> = {}): PluginSessionOpenRequest {
  return {
    agentId: "a1",
    workspaceId: "w1",
    provider: "claude",
    cwd,
    reason: "create",
    purpose: "interactive",
    title: null,
    labels: {},
    tools: [otherTool],
    env: {},
    mcpServers: { other: { type: "http", url: "https://example.com/mcp" } },
    metadata: {}, background: false,
    ...overrides,
  };
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "codegraph-plugin-")));
});

afterEach(() => {
  process.env.PATH = originalPath;
  rmSync(base, { recursive: true, force: true });
});

describe("resolveIndexRoot", () => {
  test("a directory outside any repository and without an index has no root", async () => {
    const dir = join(base, "plain");
    mkdirSync(dir);
    expect(await resolveIndexRoot(dir)).toBeNull();
  });

  test("a .codegraph directory without the database is not an index", async () => {
    const dir = repo("settings-only", false);
    mkdirSync(join(dir, ".codegraph"));
    expect(await resolveIndexRoot(dir)).toBeNull();
  });

  test("a subdirectory resolves to the indexed ancestor", async () => {
    const dir = repo("main", true);
    mkdirSync(join(dir, "src", "deep"), { recursive: true });
    expect(await resolveIndexRoot(join(dir, "src", "deep"))).toBe(dir);
  });

  test("a worktree outside the repository resolves to the indexed main checkout", async () => {
    const main = repo("main", true);
    const tree = join(base, "worktrees", "feature");
    git(main, "worktree", "add", "-q", "-b", "feature", tree);
    expect(await resolveIndexRoot(tree)).toBe(main);
  });

  test("a worktree with its own index prefers it over the main checkout", async () => {
    const main = repo("main", true);
    const tree = join(base, "worktrees", "feature");
    git(main, "worktree", "add", "-q", "-b", "feature", tree);
    index(tree);
    expect(await resolveIndexRoot(tree)).toBe(tree);
  });

  test("a worktree of an unindexed repository has no root", async () => {
    const main = repo("main", false);
    const tree = join(base, "worktrees", "feature");
    git(main, "worktree", "add", "-q", "-b", "feature", tree);
    expect(await resolveIndexRoot(tree)).toBeNull();
  });
});

describe("session open hook", () => {
  test("adds the MCP server for the index root and the diff tool, keeping earlier contributions", async () => {
    usePath(0);
    const main = repo("main", true);
    const result = await createSessionOpen()({ request: request(main) });
    expect(result?.mcpServers).toEqual({
      other: { type: "http", url: "https://example.com/mcp" },
      codegraph: { type: "stdio", command: "codegraph", args: ["serve", "--mcp", "-p", main] },
    });
    expect(result?.tools.map((tool) => tool.name)).toEqual(["other_tool", "codegraph_diff_impact"]);
  });

  test("a worktree agent serves the main checkout's index", async () => {
    usePath(0);
    const main = repo("main", true);
    const tree = join(base, "worktrees", "feature");
    git(main, "worktree", "add", "-q", "-b", "feature", tree);
    const result = await createSessionOpen()({ request: request(tree) });
    expect(result?.mcpServers.codegraph).toEqual({ type: "stdio", command: "codegraph", args: ["serve", "--mcp", "-p", main] });
  });

  test("history sessions get nothing, even in an indexed project", async () => {
    usePath(0);
    const main = repo("main", true);
    expect(await createSessionOpen()({ request: request(main, { purpose: "history" }) })).toBeUndefined();
  });

  test("an unindexed project gets nothing", async () => {
    usePath(0);
    const dir = repo("plain", false);
    expect(await createSessionOpen()({ request: request(dir) })).toBeUndefined();
  });

  test("a missing codegraph binary adds nothing", async () => {
    usePath(null);
    const main = repo("main", true);
    expect(await createSessionOpen()({ request: request(main) })).toBeUndefined();
  });

  test("a codegraph shim that fails to run counts as missing", async () => {
    usePath(1);
    const main = repo("main", true);
    expect(await createSessionOpen()({ request: request(main) })).toBeUndefined();
  });

  test("an existing codegraph entry is not overridden, but the tool is still added", async () => {
    usePath(0);
    const main = repo("main", true);
    const mine = { type: "stdio" as const, command: "/opt/codegraph", args: ["serve", "--mcp"] };
    const result = await createSessionOpen()({ request: request(main, { mcpServers: { codegraph: mine } }) });
    expect(result?.mcpServers).toEqual({ codegraph: mine });
    expect(result?.tools.map((tool) => tool.name)).toContain("codegraph_diff_impact");
  });

  test("running twice over its own output adds nothing more", async () => {
    usePath(0);
    const main = repo("main", true);
    const hook = createSessionOpen();
    const once = await hook({ request: request(main) });
    const twice = await hook({ request: once as PluginSessionOpenRequest });
    expect(twice?.tools.map((tool) => tool.name)).toEqual(["other_tool", "codegraph_diff_impact"]);
    expect(Object.keys(twice?.mcpServers ?? {})).toEqual(["other", "codegraph"]);
  });

  test("lookups are cached, so an index removed after the first open is still served until the cache expires", async () => {
    usePath(0);
    const main = repo("main", true);
    const hook = createSessionOpen();
    await hook({ request: request(main) });
    rmSync(join(main, ".codegraph"), { recursive: true });
    expect((await hook({ request: request(main) }))?.mcpServers.codegraph).toBeDefined();
    expect(await createSessionOpen()({ request: request(main) })).toBeUndefined();
  });
});

describe("formatImpact", () => {
  const report: ImpactReport = {
    indexed: true,
    indexRoot: "/repo",
    directory: "/repo-wt",
    baseRef: "origin/main",
    signature: "s",
    changedFiles: [],
    affectedCode: [],
    affectedTests: [],
    filesSkipped: 0,
    errors: [],
    takenAt: "2026-01-01T00:00:00.000Z",
    cached: false,
  };

  test("an unknown directory and a missing index each say so in one line", () => {
    expect(formatImpact({ ...report, directory: null, indexed: false, indexRoot: null })).toBe("The workspace directory is unknown.");
    expect(formatImpact({ ...report, indexed: false, indexRoot: null })).toContain("codegraph init");
  });

  test("an empty diff is a single summary line", () => {
    expect(formatImpact(report).split("\n")).toHaveLength(1);
  });

  test("lists unindexed and capped files, dependents with what reaches them, and errors", () => {
    const text = formatImpact({
      ...report,
      changedFiles: [
        { path: "a.ts", indexed: true, symbols: [{ name: "foo", kind: "function", filePath: "a.ts", startLine: 3 }], skipped: 2 },
        { path: "new.ts", indexed: false, symbols: [], skipped: 0 },
      ],
      affectedCode: [{ filePath: "b.ts", dependents: [{ name: "bar", kind: "function", filePath: "b.ts", startLine: 9, via: ["foo"] }] }],
      affectedTests: [{ filePath: "a.test.ts", dependents: [{ name: "test_foo", kind: "function", filePath: "a.test.ts", startLine: 1, via: ["foo"] }] }],
      filesSkipped: 5,
      errors: ["codegraph affected: boom"],
    });
    expect(text).toContain("2 changed files, 1 dependents in 1 files, 1 test files");
    expect(text).toContain("  a.ts: foo:3 (2 symbols skipped)");
    expect(text).toContain("  new.ts (not indexed)");
    expect(text).toContain("  5 more changed files not analysed");
    expect(text).toContain("  b.ts: bar:9 (via foo)");
    expect(text).toContain("Tests:\n  a.test.ts: test_foo:1 (via foo)");
    expect(text).toContain("Errors:\n  codegraph affected: boom");
  });
});
