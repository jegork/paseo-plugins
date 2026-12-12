import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { TestHome } from "./fixtures/home";
import type { Lock, LockEntry } from "./lock";
import { type Cache, cachePath, evaluate, parseTree, readCache, refreshUpstream, type TreeEntry, vendorSkills } from "./upstream";

const LOCKED = "1".repeat(40);
const NEWER = "2".repeat(40);
const OTHER = "3".repeat(40);
const NOW = Date.parse("2026-12-13T12:00:00Z");
const HOUR = 3_600_000;
const at = (offset: number) => new Date(NOW + offset).toISOString();

const lockOf = (skills: Record<string, LockEntry>): Lock => ({ missing: false, raw: {}, skills });
const entry = (source: string, skillPath: string, skillFolderHash: string, rest: Partial<LockEntry> = {}): LockEntry => ({ source, skillPath, skillFolderHash, ...rest });

function fakeTrees(trees: Record<string, TreeEntry[] | Error>) {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (repo: string) => {
      calls.push(repo);
      const tree = trees[repo] ?? new Error("no fixture");
      if (tree instanceof Error) throw tree;
      return tree;
    },
  };
}

const ONE: TreeEntry[] = [
  { path: ".", type: "tree", sha: OTHER },
  { path: "skills/one", type: "tree", sha: NEWER },
  { path: "skills/one/SKILL.md", type: "blob", sha: "a" },
  { path: "SKILL.md", type: "blob", sha: "b" },
  { path: "skills/.curated/x/SKILL.md", type: "blob", sha: "c" },
  { path: "docs/MYSKILL.md", type: "blob", sha: "d" },
];
const lock = lockOf({ one: entry("acme/one", "skills/one/SKILL.md", LOCKED) });

describe("refreshUpstream", () => {
  test("marks a changed folder and asks the network once an hour", async () => {
    const path = cachePath(new TestHome().dir);
    const trees = fakeTrees({ "acme/one": ONE });
    await refreshUpstream(path, [lock], trees.fetch, false, NOW);
    await refreshUpstream(path, [lock], trees.fetch, false, NOW + HOUR - 1);
    expect(trees.calls).toHaveLength(1);
    expect(evaluate(lock, await readCache(path)).get("one")).toEqual({ state: "outdated", upstream: NEWER });
    expect((await readCache(path)).repos["acme/one"]!.skills).toEqual([".", "skills/.curated/x", "skills/one"]);
    await refreshUpstream(path, [lock], trees.fetch, true, NOW + 1);
    await refreshUpstream(path, [lock], trees.fetch, false, NOW + 2 * HOUR);
    expect(trees.calls).toHaveLength(3);
  });

  test("an install after the last check asks again", async () => {
    const path = cachePath(new TestHome().dir);
    const trees = fakeTrees({ "acme/one": ONE });
    await refreshUpstream(path, [lock], trees.fetch, false, NOW);
    const updated = lockOf({ one: entry("acme/one", "skills/one/SKILL.md", NEWER, { updatedAt: at(1_000) }) });
    await refreshUpstream(path, [updated], trees.fetch, false, NOW + 2_000);
    expect(trees.calls).toHaveLength(2);
    expect(evaluate(updated, await readCache(path)).get("one")).toEqual({ state: "current" });
  });

  test("a repo that cannot be reached keeps its last answer and is reported", async () => {
    const path = cachePath(new TestHome().dir);
    const both = lockOf({ ...lock.skills, down: entry("acme/down", "skills/down/SKILL.md", LOCKED), local: entry("./folder", "x/SKILL.md", LOCKED) });
    await refreshUpstream(path, [both], fakeTrees({ "acme/one": ONE, "acme/down": [{ path: "skills/down", type: "tree", sha: NEWER }] }).fetch, false, NOW);
    const offline = fakeTrees({ "acme/one": ONE, "acme/down": new Error("rate limited") });
    expect(await refreshUpstream(path, [both], offline.fetch, false, NOW + 2 * HOUR)).toEqual({ failed: ["acme/down"] });
    const cache = await readCache(path);
    expect([cache.repos["acme/one"]!.fetchedAt, cache.repos["acme/down"]!.fetchedAt]).toEqual([at(2 * HOUR), at(0)]);
    expect(evaluate(both, cache).get("down")).toEqual({ state: "outdated", upstream: NEWER });
  });
});

test("evaluate answers unknown whenever the cache cannot prove a change", () => {
  const trees = { ".": NEWER, "skills/one": NEWER };
  const cache: Cache = { version: 1, repos: { "acme/one": { fetchedAt: at(0), trees, skills: [] } } };
  const states = evaluate(
    lockOf({
      current: entry("acme/one", "skills/one/SKILL.md", NEWER),
      root: entry("acme/one", "SKILL.md", NEWER),
      outdated: entry("acme/one", "skills/one/SKILL.md", LOCKED),
      sameMoment: entry("acme/one", "skills/one/SKILL.md", LOCKED, { updatedAt: at(0) }),
      installedLater: entry("acme/one", "skills/one/SKILL.md", LOCKED, { installedAt: at(1) }),
      neverFetched: entry("acme/none", "skills/one/SKILL.md", LOCKED),
      folderGone: entry("acme/one", "skills/gone/SKILL.md", LOCKED),
      noHash: entry("acme/one", "skills/one/SKILL.md", ""),
      noPath: { source: "acme/one", skillFolderHash: LOCKED },
    }),
    cache,
  );
  expect(Object.fromEntries([...states].map(([name, s]) => [name, s.state]))).toEqual({
    current: "current",
    root: "current",
    outdated: "outdated",
    sameMoment: "outdated",
    installedLater: "unknown",
    neverFetched: "unknown",
    folderGone: "unknown",
    noHash: "unknown",
    noPath: "unknown",
  });
});

test("a cut or broken tree is an error, and a broken cache is an empty one", async () => {
  expect(() => parseTree('{"sha":"abc","truncated":true,"tree":[]}')).toThrow("truncated");
  expect(() => parseTree("not json")).toThrow();
  const h = new TestHome();
  for (const content of ["{bogus", '{"version":99,"repos":{"a/b":{}}}', "null"]) {
    h.write(join(h.dir, "cache.json"), content);
    expect((await readCache(join(h.dir, "cache.json"))).repos).toEqual({});
  }
});

test("vendorSkills lists what installed repos ship, from global and project locks", () => {
  const repo = (skills: string[]) => ({ fetchedAt: at(0), trees: {}, skills });
  const cache: Cache = { version: 1, repos: { "acme/skills": repo([".", "skills/.curated/x", "skills/animate"]), "other/repo": repo(["skills/their"]), "not/mine": repo(["skills/z"]) } };
  const list = vendorSkills(cache, [lockOf({ animate: entry("acme/skills", "", "") }), lockOf({ their: entry("other/repo", "", ""), x: entry("never/fetched", "", ""), l: entry("local", "", "") })]);
  expect(list).toEqual([
    { source: "acme/skills", name: "skills", installed: false },
    { source: "acme/skills", name: "x", installed: false },
    { source: "acme/skills", name: "animate", installed: true },
    { source: "other/repo", name: "their", installed: true },
  ]);
});
