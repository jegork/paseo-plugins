import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { TestHome } from "./fixtures/home";
import { CodexHome, NativeDir, Omp, SymlinkDir } from "./tools";

const claudeOf = (h: TestHome) => new SymlinkDir("claude", join(h.dir, ".claude", "skills"), h.skillsDir);

describe("SymlinkDir", () => {
  test("tells apart working, broken and foreign links", async () => {
    const h = new TestHome();
    for (const n of ["ok", "foreign", "other"]) h.skill(n, "d");
    h.stub(".claude/skills", "ok", "../../.agents/skills/ok");
    h.stub(".claude/skills", "dangling", "../../.agents/skills/dangling");
    h.stub(".claude/skills", "foreign", "../../.agents/skills/other");
    h.stub(".claude/skills", "abs", join(h.dir, "elsewhere"));
    h.stub(".claude/skills", ".system", "../../.agents/skills/ok");
    const rep = await claudeOf(h).report(["ok", "foreign", "other"]);
    expect([...rep.enabled]).toEqual(["ok"]);
    expect(Object.fromEntries(rep.stubs.map((s) => [s.name, s.state]))).toEqual({ ok: "ok", dangling: "dangling", foreign: "foreign", abs: "foreign" });
  });

  test("a link to the same folder through another path works", async () => {
    const h = new TestHome();
    const real = join(h.dir, "ego");
    h.write(join(real, "SKILL.md"), "---\nname: ego\n---\n");
    h.stub(".agents/skills", "ego", real);
    h.stub(".claude/skills", "ego", real);
    const rep = await claudeOf(h).report(["ego"]);
    expect([...rep.enabled]).toEqual(["ego"]);
    expect(rep.stubs[0]!.state).toBe("ok");
  });

  test("a copied skill is visible but locked, and a folder without SKILL.md is not a skill", async () => {
    const h = new TestHome();
    h.skill("same", "d");
    h.skill("changed", "d");
    h.write(join(h.dir, ".claude/skills/same/SKILL.md"), readFileSync(join(h.skillsDir, "same/SKILL.md"), "utf8"));
    h.write(join(h.dir, ".claude/skills/changed/SKILL.md"), "older");
    h.write(join(h.dir, ".claude/skills/only/SKILL.md"), "x");
    h.write(join(h.dir, ".claude/skills/synced/abc/docs/SKILL.md"), "x");
    const rep = await claudeOf(h).report(["same", "changed"]);
    expect([...rep.enabled].sort()).toEqual(["changed", "only", "same"]);
    expect(Object.fromEntries(rep.stubs.map((s) => [s.name, s.state]))).toEqual({ same: "copy", changed: "differing copy", only: "unshared" });
    expect(rep.locked.get("same")).toMatch(/copy/);
  });

  test("a missing folder sees nothing", async () => {
    const h = new TestHome();
    expect([...(await claudeOf(h).report(["a"])).enabled]).toEqual([]);
  });

  test("toggles with relative links, repairs broken ones and never touches a real folder", async () => {
    const h = new TestHome();
    h.skill("a", "A");
    h.skill("b", "B");
    const dir = join(h.dir, ".claude", "skills");
    const c = claudeOf(h);
    await c.set("a", true);
    expect(readlinkSync(join(dir, "a"))).toBe("../../.agents/skills/a");
    await c.set("a", true);
    h.stub(".claude/skills", "b", "../../.agents/skills/gone");
    await c.set("b", true);
    expect([...(await c.report(["a", "b"])).enabled]).toEqual(["a", "b"]);
    await c.set("a", false);
    await c.set("a", false);
    expect(existsSync(join(dir, "a"))).toBe(false);
    mkdirSync(join(dir, "real"));
    await expect(c.set("real", false)).rejects.toThrow("not a link");
    await expect(c.set("real", true)).rejects.toThrow("not a link");
    expect(lstatSync(join(dir, "real")).isDirectory()).toBe(true);
  });

  test("refuses to link a skill that does not exist", async () => {
    const h = new TestHome();
    await expect(claudeOf(h).set("ghost", true)).rejects.toThrow("ghost");
    expect(existsSync(join(h.dir, ".claude/skills/ghost"))).toBe(false);
  });
});

describe("CodexHome", () => {
  test("sees every global skill without links, plus links that only carry state", async () => {
    const h = new TestHome();
    h.skill("a", "A");
    h.skill("b", "B");
    const codex = new CodexHome(join(h.dir, ".codex", "skills"), h.skillsDir);
    const rep = await codex.report(["a", "b"]);
    expect([...rep.enabled]).toEqual(["a", "b"]);
    expect(rep.locked.get("a")).toContain(".agents/skills");
    await expect(codex.set("a", false)).rejects.toThrow(".agents/skills");
    h.stub(".codex/skills", "a", "../../.agents/skills/a");
    expect(await codex.carries("a")).toBe(true);
    expect(await codex.carries("b")).toBe(false);
    await codex.forget("a");
    expect(await codex.carries("a")).toBe(false);
  });
});

describe("NativeDir", () => {
  test("shows every folder and refuses to toggle", async () => {
    const h = new TestHome();
    const root = h.project("proj");
    h.bareSkill(root, "alpha", "d");
    h.write(join(root, ".claude/skills/.hidden"), "x");
    const c = new NativeDir("claude", join(root, ".claude", "skills"));
    const rep = await c.report(["alpha", "global-only"]);
    expect([...rep.enabled]).toEqual(["alpha"]);
    await expect(c.set("alpha", false)).rejects.toThrow("directly");
  });
});

describe("Omp", () => {
  const all = ["handoff", "omp-review", "omp-runtime", "tdd", "omphalos"];

  test("hides names that match its ignore patterns, and nothing without a config", async () => {
    const h = new TestHome();
    const omp = new Omp(h.ompConfig);
    expect([...(await omp.report(all)).enabled]).toEqual(all);
    h.ompIgnore("handoff", '"omp-*"', '"[broken"');
    expect([...(await omp.report(all)).enabled]).toEqual(["tdd", "omphalos"]);
    expect((await omp.report(all)).locked.get("omp-review")).toContain("omp-*");
    expect((await omp.report(all)).locked.has("handoff")).toBe(false);
  });

  test("a malformed config is an error, not an empty ignore list", async () => {
    const h = new TestHome();
    h.write(h.ompConfig, "skills: [\n");
    await expect(new Omp(h.ompConfig).report(["x"])).rejects.toThrow("config.yml");
    await expect(new Omp(h.ompConfig).set("x", false)).rejects.toThrow("config.yml");
    expect(readFileSync(h.ompConfig, "utf8")).toBe("skills: [\n");
  });

  test("edits only the ignore list", async () => {
    const h = new TestHome();
    const before = `# keep this comment\nskills:\n  ignoredSkills:\n    - handoff\n    - omp-* # trailing\nother: ${"long ".repeat(40)}end\nlist:\n  - 1\n`;
    h.write(h.ompConfig, before);
    const omp = new Omp(h.ompConfig);
    await omp.set("tdd", false);
    await omp.set("tdd", false);
    expect(readFileSync(h.ompConfig, "utf8")).toBe(before.replace("# trailing\n", "# trailing\n    - tdd\n"));
    await omp.set("handoff", true);
    await omp.set("tdd", true);
    expect(readFileSync(h.ompConfig, "utf8")).toBe(before.replace("    - handoff\n", ""));
    await expect(omp.set("omp-review", true)).rejects.toThrow("omp-*");
    await omp.set("omp-review", false);
    expect(readFileSync(h.ompConfig, "utf8")).toBe(before.replace("    - handoff\n", ""));
  });

  test("creates a private config when there is none, and fills an empty section", async () => {
    const h = new TestHome();
    const omp = new Omp(h.ompConfig);
    await omp.set("x", true);
    expect(existsSync(h.ompConfig)).toBe(false);
    await omp.set("x", false);
    expect([...(await omp.report(["x", "y"])).enabled]).toEqual(["y"]);
    expect(lstatSync(h.ompConfig).mode & 0o777).toBe(0o600);
    h.write(h.ompConfig, "skills:\nother: 1\n");
    await omp.set("x", false);
    expect([...(await omp.report(["x"])).enabled]).toEqual([]);
    expect(readFileSync(h.ompConfig, "utf8")).toContain("other: 1");
  });
});
