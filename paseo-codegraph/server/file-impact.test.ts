import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fileImpact } from "./file-impact";

const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const originalPath = process.env.PATH;
let base: string;
let stub: string;

const SOURCE = [
  'import { check } from "./check";', // 1
  "", // 2
  "export function login(user) {", // 3
  "  return check(user);", // 4
  "}", // 5
  "", // 6
  "export class Session {", // 7
  "  constructor() {}", // 8
  "  refresh() {", // 9
  "    return login(1);", // 10
  "  }", // 11
  "}", // 12
  "", // 13
  "export const LIMIT = 3;", // 14
  "", // 15
].join("\n");

const NODE_OUTPUT = `**src/auth.ts** — 5 symbols, used by 2 files: src/api.ts, tests/auth.test.ts

**Symbols**
- \`login\` (function) (user) — :3
- \`Session\` (class) — :7
- \`constructor\` (method) () — :8
- \`refresh\` (method) () — :9
- \`LIMIT\` (constant) = 3 — :14

> Drop \`symbolsOnly\` (or pass \`offset\`/\`limit\`) to read the source, like Read.
`;

function impactJson(symbol: string, line: number, others: { name: string; kind: string; filePath: string; startLine: number }[] = []): string {
  return JSON.stringify({ symbol, depth: 2, affected: [{ name: symbol, kind: "function", filePath: "src/auth.ts", startLine: line }, ...others] });
}

const IMPACTS: Record<string, string> = {
  login: impactJson("login", 3, [
    { name: "refresh", kind: "method", filePath: "src/auth.ts", startLine: 9 },
    { name: "handler", kind: "function", filePath: "src/api.ts", startLine: 10 },
    { name: "test_login", kind: "function", filePath: "tests/auth.test.ts", startLine: 5 },
  ]),
  Session: impactJson("Session", 7, [{ name: "app.ts", kind: "file", filePath: "src/app.ts", startLine: 1 }]),
  refresh: impactJson("refresh", 9),
};

function git(cwd: string, ...args: string[]): void {
  execFileSync(realGit, ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, stdio: "ignore" });
}

function repo(name: string, indexed: boolean): string {
  const dir = join(base, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "auth.ts"), SOURCE);
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  if (indexed) {
    mkdirSync(join(dir, ".codegraph"));
    writeFileSync(join(dir, ".codegraph", "codegraph.db"), "");
  }
  return dir;
}

/** a PATH holding git and, unless `binary` is false, a codegraph stub answering from files in `stub` and logging its argv */
function usePath({ binary = true, node = NODE_OUTPUT }: { binary?: boolean; node?: string } = {}): void {
  stub = mkdtempSync(join(base, "stub-"));
  const bin = join(stub, "bin");
  mkdirSync(bin);
  symlinkSync(realGit, join(bin, "git"));
  writeFileSync(join(stub, "node.txt"), node);
  writeFileSync(join(stub, "affected.json"), JSON.stringify({ changedFiles: ["src/auth.ts"], affectedTests: ["tests/auth.test.ts", "tests/other.test.ts"] }));
  for (const [symbol, json] of Object.entries(IMPACTS)) writeFileSync(join(stub, `impact-${symbol}.json`), json);
  if (binary) {
    const script = `#!/bin/sh
echo "$*" >> "${stub}/calls.log"
case "$1" in
  node) /bin/cat "${stub}/node.txt" ;;
  impact) if [ -f "${stub}/impact-$2.json" ]; then /bin/cat "${stub}/impact-$2.json"; else echo "Symbol \\"$2\\" not found"; fi ;;
  affected) /bin/cat "${stub}/affected.json" ;;
esac
`;
    writeFileSync(join(bin, "codegraph"), script);
    chmodSync(join(bin, "codegraph"), 0o755);
  }
  process.env.PATH = bin;
}

function calls(): string[] {
  const log = join(stub, "calls.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "codegraph-file-")));
});

afterEach(() => {
  process.env.PATH = originalPath;
  rmSync(base, { recursive: true, force: true });
});

describe("fileImpact", () => {
  test("a range spanning two symbols puts both first and focused, the rest follow unfocused in file order", async () => {
    usePath();
    const main = repo("main", true);
    const report = await fileImpact({ path: join(main, "src", "auth.ts"), lineStart: 4, lineEnd: 7 });
    expect(report.status).toBe("ok");
    expect(report.symbols.map((symbol) => [symbol.name, symbol.focused])).toEqual([
      ["login", true],
      ["Session", true],
      ["refresh", false],
    ]);
    expect(report.symbols[1]).toMatchObject({ startLine: 7, endLine: 12 });
  });

  test("a range outside every symbol and no range at all both focus nothing", async () => {
    usePath();
    const main = repo("main", true);
    const path = join(main, "src", "auth.ts");
    for (const input of [{ path, lineStart: 1, lineEnd: 2 }, { path, lineStart: 14 }, { path }]) {
      const report = await fileImpact(input);
      expect(report.symbols.map((symbol) => symbol.name)).toEqual(["login", "Session", "refresh"]);
      expect(report.symbols.some((symbol) => symbol.focused)).toBe(false);
    }
  });

  test("dependents exclude the file itself, tests are split out, and affected-only tests are listed once", async () => {
    usePath();
    const main = repo("main", true);
    const report = await fileImpact({ path: join(main, "src", "auth.ts") });
    const login = report.symbols.find((symbol) => symbol.name === "login");
    expect(login?.dependents).toEqual([{ filePath: "src/api.ts", dependents: [{ name: "handler", kind: "function", filePath: "src/api.ts", startLine: 10, via: ["login"] }] }]);
    expect(login?.tests.map((file) => file.filePath)).toEqual(["tests/auth.test.ts"]);
    expect(report.fileTests).toEqual(["tests/other.test.ts"]);
    expect(calls()).toContain(`impact login -f src/auth.ts --json -d 2 -p ${main}`);
  });

  test("a symbol nothing depends on is kept with empty lists, and a name impact cannot place is skipped", async () => {
    usePath();
    const main = repo("main", true);
    const report = await fileImpact({ path: join(main, "src", "auth.ts") });
    expect(report.symbols.find((symbol) => symbol.name === "refresh")).toMatchObject({ dependents: [], tests: [] });
    expect(report.symbols.find((symbol) => symbol.name === "constructor")).toBeUndefined();
    expect(report.skipped).toBe(1);
  });

  test("a file in an unindexed project says so without calling codegraph", async () => {
    usePath();
    const dir = repo("plain", false);
    const report = await fileImpact({ path: join(dir, "src", "auth.ts") });
    expect(report).toMatchObject({ status: "no-index", indexRoot: null, symbols: [] });
    expect(calls()).toEqual([]);
  });

  test("a file the index does not know and a file with only constants get their own states", async () => {
    usePath({ node: 'No indexed file matches "src/auth.ts". Codegraph indexes source files.\n' });
    const main = repo("main", true);
    expect((await fileImpact({ path: join(main, "src", "auth.ts") })).status).toBe("file-not-indexed");

    usePath({ node: "**src/auth.ts**\n\n**Symbols**\n- `LIMIT` (constant) = 3 — :14\n" });
    const other = repo("other", true);
    expect((await fileImpact({ path: join(other, "src", "auth.ts") })).status).toBe("no-symbols");
  });

  test("a file in a worktree is looked up by its worktree-relative path in the main checkout's index", async () => {
    usePath();
    const main = repo("main", true);
    const tree = join(base, "worktrees", "feature");
    git(main, "worktree", "add", "-q", "-b", "feature", tree);
    const report = await fileImpact({ path: join(tree, "src", "auth.ts"), lineStart: 3 });
    expect(report).toMatchObject({ status: "ok", indexRoot: main, projectRoot: tree, relativePath: "src/auth.ts" });
    expect(report.symbols[0]).toMatchObject({ name: "login", focused: true });
    expect(calls()[0]).toBe(`node --file src/auth.ts --symbols-only -p ${main}`);
  });

  test("a missing codegraph binary is its own state", async () => {
    usePath({ binary: false });
    const main = repo("main", true);
    expect((await fileImpact({ path: join(main, "src", "auth.ts") })).status).toBe("binary-missing");
  });

  test("a deleted file reports missing", async () => {
    usePath();
    const main = repo("main", true);
    expect((await fileImpact({ path: join(main, "src", "gone.ts") })).status).toBe("missing");
  });

  test("a repeat with the same mtime is served from the cache, a new mtime recomputes", async () => {
    usePath();
    const main = repo("main", true);
    const path = join(main, "src", "auth.ts");
    const first = await fileImpact({ path });
    const made = calls().length;
    const again = await fileImpact({ path, lineStart: 9 });
    expect(first.cached).toBe(false);
    expect(again.cached).toBe(true);
    expect(calls()).toHaveLength(made);
    expect(again.symbols[0]).toMatchObject({ name: "refresh", focused: true });

    utimesSync(path, new Date(), new Date(Date.now() + 5_000));
    const changed = await fileImpact({ path });
    expect(changed.cached).toBe(false);
    expect(calls().filter((line) => line.startsWith("node "))).toHaveLength(2);
  });
});
