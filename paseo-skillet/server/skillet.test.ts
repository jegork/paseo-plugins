import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ExecError } from "./exec";
import { TestHome } from "./fixtures/home";
import { Registry } from "./registry";
import { Skillet } from "./skillet";
import { Dotfiles } from "./sync";
import type { TreeEntry } from "./upstream";

type Paseo = PluginHandlerContext["paseo"];

/** only the calls the service makes; everything below it runs on a real folder */
function fakePaseo(roots: string[], agent?: { provider: string; cwd: string; commands?: unknown }): Paseo {
  return {
    projects: { list: async () => ({ projects: roots.map((projectRootPath) => ({ projectRootPath })) }) },
    workspaces: { list: async () => ({ entries: [] }) },
    agents: {
      ref: () => ({
        refresh: async () => (agent === undefined ? null : { agent }),
        commands: async () => {
          if (agent?.commands === undefined) throw new Error("session is closed");
          return { commands: agent.commands };
        },
        timeline: { refetch: async () => ({ agent, entries: [{ timestamp: "t", item: { type: "user_message", text: "/a go" } }] }) },
      }),
    },
  } as unknown as Paseo;
}

function setup(cli: (args: string[]) => void = () => {}, trees: Record<string, TreeEntry[]> = {}) {
  const h = new TestHome();
  const registry = new Registry(h.dir, async (_command, args) => {
    cli(args);
    return "";
  });
  const skillet = new Skillet(h.dir, registry, new Dotfiles(h.dir, async () => ""), async (repo) => trees[repo] ?? Promise.reject(new Error("offline")));
  return { h, skillet };
}

describe("overview", () => {
  test("shows switches with the reason when one is fixed, and no switch for Codex at home", async () => {
    const { h, skillet } = setup();
    h.skill("a", "A");
    h.skill("b", "B");
    h.stub(".claude/skills", "a", "../../.agents/skills/a");
    h.ompIgnore("b*");
    const root = h.project("bare");
    h.bareSkill(root, "p", "P");
    const { skills, projects, checkedAt } = await skillet.overview(fakePaseo([root]));
    expect(skills.map((s) => [s.name, s.scope, s.switches.map((t) => `${t.tool} ${t.on ? "on" : "off"}${t.locked === null ? "" : " fixed"}`)])).toEqual([
      ["a", null, ["claude on", "omp on"]],
      ["b", null, ["claude off", "omp off fixed"]],
      ["p", root, ["claude on fixed", "codex off"]],
    ]);
    expect(projects).toEqual([{ root, name: "bare" }]);
    expect(checkedAt).toBeNull();
  });

  test("marks an outdated skill after a check, and the repo that failed keeps the date open", async () => {
    const trees = { "acme/a": [{ path: "skills/a", type: "tree", sha: "2".repeat(40) }] };
    const { h, skillet } = setup(undefined, trees);
    h.skill("a", "A");
    h.lock({ a: "acme/a" }, { a: "1".repeat(40) });
    expect(await skillet.check(fakePaseo([]), true)).toEqual({ failed: [] });
    let overview = await skillet.overview(fakePaseo([]));
    expect([overview.skills[0]!.outdated, overview.checkedAt === null]).toEqual([true, false]);
    h.skill("b", "B");
    h.lock({ a: "acme/a", b: "acme/b" }, { a: "1".repeat(40) });
    expect(await skillet.check(fakePaseo([]), false)).toEqual({ failed: ["acme/b"] });
    overview = await skillet.overview(fakePaseo([]));
    expect(overview.checkedAt).toBeNull();
  });
});

describe("read", () => {
  test("gives the text without frontmatter and the file list, for known skills only", async () => {
    const { h, skillet } = setup();
    h.skill("a", "A");
    h.file("a", "docs/more.md", "x");
    const root = h.project("proj");
    h.projectSkill(root, "p", "P");
    expect(await skillet.read(fakePaseo([]), null, "a")).toEqual({ body: "# a", files: ["SKILL.md", "docs/more.md"] });
    expect((await skillet.read(fakePaseo([root]), root, "p")).body).toBe("# p");
    await expect(skillet.read(fakePaseo([]), root, "p")).rejects.toThrow("not open in Paseo");
    await expect(skillet.read(fakePaseo([]), null, "../../etc")).rejects.toThrow("no skill named");
  });
});

describe("an agent's skills", () => {
  test("come from the disk when its session cannot answer", async () => {
    const { h, skillet } = setup();
    h.skill("a", "A");
    const paseo = fakePaseo([], { provider: "omp", cwd: h.project("plain") });
    expect((await skillet.available(paseo, "x")).skills.map((s) => [s.name, s.command])).toEqual([["a", null]]);
    expect(await skillet.used(paseo, "x")).toEqual({ skills: [{ name: "a", count: 1, lastAt: "t" }] });
    await expect(skillet.available(fakePaseo([]), "x")).rejects.toThrow("gone");
  });
});

describe("run", () => {
  test("switches a tool, and says when the tool does not read that place", async () => {
    const { h, skillet } = setup();
    h.skill("a", "A");
    const paseo = fakePaseo([]);
    const toggle = { type: "toggle", scope: null, name: "a", tool: "claude" } as const;
    expect(await skillet.run(paseo, { ...toggle, on: true })).toEqual({ state: "done", message: "a is on for Claude" });
    expect(existsSync(join(h.dir, ".claude/skills/a/SKILL.md"))).toBe(true);
    expect(await skillet.run(paseo, { ...toggle, on: false })).toEqual({ state: "done", message: "a is off for Claude" });
    const root = h.project("proj");
    h.projectSkill(root, "p", "P");
    expect(await skillet.run(fakePaseo([root]), { ...toggle, scope: root, name: "p", tool: "omp", on: false })).toMatchObject({ state: "failed", message: expect.stringContaining("omp does not read") });
    expect(await skillet.run(paseo, { ...toggle, name: "gone", on: true })).toMatchObject({ state: "failed" });
  });

  test("an update tells a real change from none", async () => {
    let next: Record<string, string> = {};
    const { h, skillet } = setup(() => h.lock({ a: "acme/a", b: "acme/a" }, next));
    h.skill("a", "A");
    h.skill("b", "B");
    h.lock({ a: "acme/a", b: "acme/a" });
    const message = async (name: string | null) => (await skillet.run(fakePaseo([]), { type: "update", name }) as { message: string }).message;
    expect(await message("a")).toBe("a was already up to date");
    expect(await message(null)).toBe("Everything was already up to date");
    next = { a: "2".repeat(40) };
    expect(await message("a")).toBe("Updated a");
    next = { a: "3".repeat(40), b: "3".repeat(40) };
    expect(await message(null)).toBe("Updated a, b");
  });
});

test("an update keeps a skill off that was off, although the skills cli links it again", async () => {
  const { h, skillet } = setup(() => {
    for (const name of ["off", "on"]) if (!existsSync(join(h.dir, ".claude/skills", name))) h.stub(".claude/skills", name, `../../.agents/skills/${name}`);
  });
  for (const name of ["off", "on"]) h.skill(name, name);
  h.lock({ off: "acme/a", on: "acme/a" });
  h.stub(".claude/skills", "on", "../../.agents/skills/on");
  for (const name of ["off", null]) {
    await skillet.run(fakePaseo([]), { type: "update", name });
    const { skills } = await skillet.overview(fakePaseo([]));
    expect(skills.map((s) => [s.name, s.switches.find((t) => t.tool === "claude")!.on])).toEqual([
      ["off", false],
      ["on", true],
    ]);
  }
});

describe("search", () => {
  test("an empty query lists what the installed repos still have", async () => {
    const tree = ["a", "other"].map((name) => ({ path: `skills/${name}/SKILL.md`, type: "blob", sha: "x" }));
    const { h, skillet } = setup(undefined, { "acme/a": tree });
    h.skill("a", "A");
    h.lock({ a: "acme/a" });
    await skillet.check(fakePaseo([]), false);
    const { hits } = await skillet.search(fakePaseo([]), " ");
    expect(hits.map((hit) => [hit.source, hit.name, hit.installed])).toEqual([
      ["acme/a", "a", true],
      ["acme/a", "other", false],
    ]);
  });
});

describe("Dotfiles", () => {
  const status = (run: ConstructorParameters<typeof Dotfiles>[1]) => new Dotfiles("/h", run).status();

  test("tells a missing skillet from an old or failing one", async () => {
    expect(await status(() => Promise.reject(new ExecError("skillet is not installed", "", true)))).toEqual({ state: "missing" });
    expect(await status(() => Promise.reject(new ExecError("no store configured", "", false)))).toEqual({ state: "unusable", reason: "no store configured" });
    expect(await status(async () => "1 change not captured\n")).toMatchObject({ state: "unusable", reason: expect.stringContaining("newer") });
    const ready = { branch: "main", ahead: 2, uncaptured: [{ path: "a" }], stale: [{ path: "b", conflict: true, take: "rm", keep: "chezmoi add" }], uncommitted: ["c"] };
    expect(await status(async () => JSON.stringify(ready))).toEqual({ state: "ready", branch: "main", ahead: 2, pending: 2, newer: [{ path: "b", conflict: true, here: false, there: false }] });
  });

  test("pushes only when asked", async () => {
    const calls: string[] = [];
    const dotfiles = new Dotfiles("/h", async (_command, args) => {
      calls.push(args.slice(2).join(" "));
      return "committed\npushed\n";
    });
    expect(await dotfiles.sync(false)).toBe("pushed");
    await dotfiles.sync(true);
    expect(calls).toEqual(["sync", "sync --push"]);
  });
});
