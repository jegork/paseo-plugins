import { existsSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { installSkill, moveSkill, removeSkill, renameSkill } from "./changes";
import { TestHome } from "./fixtures/home";
import { contentHash, treeHash } from "./hash";
import { loadInventory } from "./inventory";
import { readLock } from "./lock";
import { Registry } from "./registry";

const SHARED = "../../.agents/skills";
const read = (...path: string[]) => readFileSync(join(...path), "utf8");
const claude = (root: string, name: string) => join(root, ".claude/skills", name);

/** stands in for the skills cli, which needs the network */
function fakeCli(act: (args: string[]) => void | Promise<void> = () => {}) {
  const calls: string[] = [];
  const registry = new Registry("/unused", async (_command, args) => {
    calls.push(args.join(" "));
    await act(args);
    return "";
  });
  return { calls, registry };
}

/** every path and file content below the home, to prove that a refused change touched nothing */
const snapshot = (h: TestHome) => treeHash(h.dir);

describe("installSkill", () => {
  test("links the new skill for Claude and adds it to the index", async () => {
    const h = new TestHome();
    h.readme("| `a` | own | A |");
    h.skill("a", "A");
    const { calls, registry } = fakeCli(() => {
      h.skill("fresh", "does fresh things");
      h.lock({ fresh: "acme/skills" });
    });
    await installSkill(await loadInventory(h.dir, []), registry, "acme/skills", "fresh");
    expect(calls).toEqual(["skills add acme/skills --skill fresh -a universal -g -y"]);
    expect(readlinkSync(claude(h.dir, "fresh"))).toBe(`${SHARED}/fresh`);
    expect(read(h.readmeFile)).toContain("| `fresh` | vendored (acme/skills) | does fresh things |");
    expect((await loadInventory(h.dir, [])).findings).toEqual([]);
  });

  test("never replaces an own skill, or one from another repo, or a folder Claude has", async () => {
    const h = new TestHome();
    h.skill("mine", "M");
    h.skill("theirs", "T");
    h.lock({ theirs: "acme/skills" });
    h.write(join(claude(h.dir, "solo"), "SKILL.md"), "x");
    const { calls, registry } = fakeCli();
    const inventory = await loadInventory(h.dir, []);
    for (const name of ["mine", "theirs", "solo"]) await expect(installSkill(inventory, registry, "other/repo", name)).rejects.toThrow("already");
    expect(calls).toEqual([]);
  });

  test("a cli that installs nothing is an error", async () => {
    const h = new TestHome();
    await expect(installSkill(await loadInventory(h.dir, []), fakeCli().registry, "acme/skills", "nope")).rejects.toThrow("acme/skills has no skill named nope");
  });
});

describe("removeSkill", () => {
  test("an own skill takes its links, omp entry and row along", async () => {
    const h = new TestHome();
    h.skill("mine", "M");
    h.skill("stay", "S");
    h.stub(".claude/skills", "mine", `${SHARED}/mine`);
    h.stub(".codex/skills", "mine", `${SHARED}/mine`);
    h.ompIgnore("mine", "omp-*");
    h.readme("| `mine` | own | M |", "| `stay` | own | S |");
    const { calls, registry } = fakeCli();
    await removeSkill(await loadInventory(h.dir, []), registry, null, "mine");
    expect(calls).toEqual([]);
    const after = await loadInventory(h.dir, []);
    expect(after.global.skills.map((s) => s.name)).toEqual(["stay"]);
    expect(after.findings).toEqual([]);
    expect([...after.global.reports.values()].flatMap((r) => r.stubs)).toEqual([]);
    expect(read(h.ompConfig)).not.toContain("- mine");
    expect(read(h.ompConfig)).toContain("- omp-*");
  });

  test("a vendored skill goes through the skills cli, whose word is checked", async () => {
    const h = new TestHome();
    h.skill("vend", "V");
    h.lock({ vend: "acme/skills" });
    h.readme("| `vend` | vendored (acme/skills) | V |");
    const inventory = await loadInventory(h.dir, []);
    await expect(removeSkill(inventory, fakeCli().registry, null, "vend")).rejects.toThrow("still there");
    expect(read(h.readmeFile)).toContain("`vend`");
    const { calls, registry } = fakeCli(() => rmSync(join(h.skillsDir, "vend"), { recursive: true }));
    await removeSkill(inventory, registry, null, "vend");
    expect(calls).toEqual(["skills remove -s vend -g -y"]);
    expect(read(h.readmeFile)).not.toContain("`vend`");
  });

  test("a project skill leaves its global twin's row alone and drops its lock entry", async () => {
    const h = new TestHome();
    h.skill("twin", "T");
    h.readme("| `twin` | own | T |");
    const root = h.project("proj");
    h.projectSkill(root, "twin", "P");
    h.projectSkill(root, "stay", "S");
    await h.projectLock(root, { twin: "acme/repo", stay: "acme/repo" });
    h.stub(".claude/skills", "twin", `${SHARED}/twin`, root);
    await removeSkill(await loadInventory(h.dir, [root]), fakeCli().registry, root, "twin");
    expect(Object.keys((await readLock(join(root, "skills-lock.json"))).skills)).toEqual(["stay"]);
    expect(existsSync(join(h.skillsDir, "twin"))).toBe(true);
    expect((await loadInventory(h.dir, [root])).findings).toEqual([]);
  });

  test("links and real copies are refused before anything changes", async () => {
    const h = new TestHome();
    h.write(join(h.dir, "elsewhere/SKILL.md"), "---\nname: linked\ndescription: L\n---\n");
    h.stub(".agents/skills", "linked", join(h.dir, "elsewhere"));
    h.skill("copied", "C");
    h.lock({ copied: "acme/skills" });
    h.write(join(claude(h.dir, "copied"), "SKILL.md"), "edited in claude");
    const before = await snapshot(h);
    const { calls, registry } = fakeCli();
    const inventory = await loadInventory(h.dir, []);
    await expect(removeSkill(inventory, registry, null, "linked")).rejects.toThrow("another tool owns");
    await expect(removeSkill(inventory, registry, null, "copied")).rejects.toThrow("own copy");
    await expect(removeSkill(inventory, registry, null, "../elsewhere")).rejects.toThrow("no skill named");
    expect(calls).toEqual([]);
    expect(await snapshot(h)).toBe(before);
  });
});

describe("renameSkill", () => {
  test("moves the folder, references, on/off state and row, and leaves vendored files alone", async () => {
    const h = new TestHome();
    h.rawSkill("old", "---\nname: 'old'\ndescription: O\n---\nsee the `old` skill and the `other` skill\n");
    h.rawSkill("other", "---\nname: other\ndescription: X\n---\nuse the `old` Skill here\n");
    h.file("other", "docs/more.md", "`old` skill again, not `older` skill\n");
    h.skill("older", "longer name");
    h.rawSkill("vend", "---\nname: vend\ndescription: V\n---\nthe `old` skill is upstream\n");
    h.lock({ vend: "acme/skills" });
    for (const name of ["old", "other"]) h.stub(".claude/skills", name, `${SHARED}/${name}`);
    h.ompIgnore("old", "omp-*");
    h.readme("| `old` | own | O |", "| `older` | own | longer name |", "| `other` | own | X |", "| `vend` | vendored (acme/skills) | V |");
    const uses = h.project("uses");
    h.projectSkill(uses, "p", "then the `old` skill");
    const hasOwn = h.project("has-own");
    h.projectSkill(hasOwn, "old", "project one");
    h.projectSkill(hasOwn, "q", "then the `old` skill");

    expect(await renameSkill(await loadInventory(h.dir, [uses, hasOwn]), null, "old", "fresh")).toEqual({ rewrittenFiles: 4, untouchedReferences: ["vend"] });

    expect(existsSync(join(h.skillsDir, "old"))).toBe(false);
    expect(read(h.skillsDir, "fresh/SKILL.md")).toBe("---\nname: fresh\ndescription: O\n---\nsee the `fresh` skill and the `other` skill\n");
    expect(read(h.skillsDir, "other/SKILL.md")).toContain("use the `fresh` Skill here");
    expect(read(h.skillsDir, "other/docs/more.md")).toBe("`fresh` skill again, not `older` skill\n");
    expect(read(h.skillsDir, "vend/SKILL.md")).toContain("the `old` skill is upstream");
    expect(read(uses, ".agents/skills/p/SKILL.md")).toContain("the `fresh` skill");
    expect(read(hasOwn, ".agents/skills/q/SKILL.md")).toContain("the `old` skill");
    const after = await loadInventory(h.dir, []);
    expect([...after.global.reports.get("claude")!.enabled]).toEqual(["fresh", "other"]);
    expect([...after.global.reports.get("omp")!.enabled]).toEqual(["older", "other", "vend"]);
    expect(read(h.readmeFile)).toContain("| `fresh` | own | O |");
    expect(after.findings.map((f) => [f.check, f.skill])).toEqual([["xref", "vend"]]);
  });

  test("refusals leave everything as it was", async () => {
    const h = new TestHome();
    for (const name of ["own", "taken", "vend", "copied"]) h.skill(name, name);
    h.lock({ vend: "acme/skills" });
    h.write(join(claude(h.dir, "solo"), "SKILL.md"), "claude only");
    h.write(join(claude(h.dir, "copied"), "SKILL.md"), "claude copy");
    h.write(join(h.skillsDir, "README.md"), "# Index\n");
    const before = await snapshot(h);
    const inventory = await loadInventory(h.dir, []);
    for (const [from, to, why] of [
      ["vend", "x", "owns the name"],
      ["nope", "x", "no skill named nope"],
      ["own", "taken", "already exists"],
      ["own", "own", "already exists"],
      ["own", "Bad", "not a valid"],
      ["own", "a b", "not a valid"],
      ["own", "../x", "not a valid"],
      ["own", "solo", "claude already has"],
      ["copied", "x", "own copy"],
    ] as const) {
      await expect(renameSkill(inventory, null, from, to), `${from} -> ${to}`).rejects.toThrow(why);
    }
    expect(await snapshot(h)).toBe(before);
  });

  test("a project skill keeps the global one and its references", async () => {
    const h = new TestHome();
    h.rawSkill("g", "---\nname: g\ndescription: G\n---\nthe `same` skill\n");
    h.skill("same", "S");
    h.readme("| `g` | own | G |", "| `same` | own | S |");
    const root = h.project("proj");
    h.projectSkill(root, "same", "the `same` skill");
    h.stub(".claude/skills", "same", `${SHARED}/same`, root);
    await renameSkill(await loadInventory(h.dir, [root]), root, "same", "mine");
    expect(read(h.skillsDir, "g/SKILL.md")).toContain("`same` skill");
    expect(read(h.readmeFile)).toContain("`same`");
    expect(readlinkSync(claude(root, "mine"))).toBe(`${SHARED}/mine`);
    expect((await loadInventory(h.dir, [root])).findings).toEqual([]);
  });
});

describe("moveSkill", () => {
  test("home to project: links follow, omp entry and row go, no lock entry appears", async () => {
    const h = new TestHome();
    h.skill("mine", "M");
    h.skill("hidden", "H");
    h.stub(".claude/skills", "mine", `${SHARED}/mine`);
    h.ompIgnore("mine", "omp-*");
    h.readme("| `mine` | own | M |", "| `hidden` | own | H |");
    const root = h.project("proj");
    h.projectSkill(root, "other", "O");
    for (const name of ["mine", "hidden"]) await moveSkill(await loadInventory(h.dir, [root]), null, name, root);
    const after = await loadInventory(h.dir, [root]);
    expect(after.global.skills).toEqual([]);
    expect(after.projects[0]!.skills.map((s) => s.name)).toEqual(["hidden", "mine", "other"]);
    expect([...after.projects[0]!.reports.get("claude")!.enabled]).toEqual(["mine"]);
    expect(existsSync(join(root, ".codex"))).toBe(false);
    expect(existsSync(join(root, "skills-lock.json"))).toBe(false);
    expect(read(h.ompConfig)).not.toContain("- mine");
    expect(after.findings).toEqual([]);
  });

  test("project to home and back converts the lock entry each way", async () => {
    const h = new TestHome();
    const root = h.project("proj");
    h.projectSkill(root, "vend", "V");
    h.projectSkill(root, "stay", "S");
    h.readme();
    await h.projectLock(root, { vend: "acme/skills", stay: "acme/other" });
    h.stub(".claude/skills", "vend", `${SHARED}/vend`, root);
    const projectLock = join(root, "skills-lock.json");

    await moveSkill(await loadInventory(h.dir, [root]), root, "vend", null);
    const home = (await readLock(h.lockFile)).skills.vend!;
    expect(home).toMatchObject({ source: "acme/skills", sourceType: "github", skillPath: "skills/vend/SKILL.md", skillFolderHash: await treeHash(join(h.skillsDir, "vend")) });
    expect(home.computedHash).toBeUndefined();
    expect(JSON.parse(read(h.lockFile)).version).toBe(3);
    expect(Object.keys((await readLock(projectLock)).skills)).toEqual(["stay"]);
    expect(readlinkSync(claude(h.dir, "vend"))).toBe(`${SHARED}/vend`);
    expect(existsSync(claude(root, "vend"))).toBe(false);
    expect(read(h.readmeFile)).toContain("| `vend` | vendored (acme/skills) | V |");
    expect((await loadInventory(h.dir, [root])).findings).toEqual([]);

    await moveSkill(await loadInventory(h.dir, [root]), null, "vend", root);
    const back = (await readLock(projectLock)).skills.vend!;
    expect(back.computedHash).toBe(await contentHash(join(root, ".agents/skills/vend")));
    expect(back.skillFolderHash).toBeUndefined();
    expect((await readLock(h.lockFile)).skills).toEqual({});
    expect((await loadInventory(h.dir, [root])).findings).toEqual([]);
  });

  test("into a project that keeps skills in .claude, Codex gets a link because it saw the skill at home", async () => {
    const h = new TestHome();
    h.skill("mine", "M");
    const root = h.project("bare");
    h.bareSkill(root, "other", "O");
    await moveSkill(await loadInventory(h.dir, [root]), null, "mine", root);
    expect(existsSync(join(root, ".claude/skills/mine/SKILL.md"))).toBe(true);
    expect(readlinkSync(join(root, ".codex/skills/mine"))).toBe("../../.claude/skills/mine");
    await moveSkill(await loadInventory(h.dir, [root]), root, "mine", null);
    expect(existsSync(join(h.skillsDir, "mine/SKILL.md"))).toBe(true);
    expect(readlinkSync(claude(h.dir, "mine"))).toBe(`${SHARED}/mine`);
    expect((await loadInventory(h.dir, [root])).findings).toEqual([]);
  });

  test("refusals leave everything as it was", async () => {
    const h = new TestHome();
    h.skill("twin", "T");
    h.skill("copied", "C");
    h.write(join(claude(h.dir, "copied"), "SKILL.md"), "claude copy");
    h.write(join(claude(h.dir, "solo"), "SKILL.md"), "claude only");
    const [a, b] = [h.project("a"), h.project("b")];
    for (const name of ["twin", "clash", "solo"]) h.projectSkill(a, name, name);
    h.projectSkill(b, "clash", "clash");
    const before = await snapshot(h);
    const inventory = await loadInventory(h.dir, [a, b]);
    for (const [scope, name, target, why] of [
      [a, "clash", b, "already has a skill named clash"],
      [a, "twin", b, "shadow"],
      [a, "twin", a, "already there"],
      [a, "twin", null, "already has a skill named twin"],
      [a, "solo", null, "claude already has"],
      [a, "clash", join(h.dir, "unknown"), "not a project"],
      [null, "copied", b, "own copy"],
    ] as const) {
      await expect(moveSkill(inventory, scope, name, target), `${name} -> ${target}`).rejects.toThrow(why);
    }
    expect(await snapshot(h)).toBe(before);
  });
});
