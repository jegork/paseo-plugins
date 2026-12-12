import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { TestHome } from "./fixtures/home";
import { loadInventory } from "./inventory";
import { findProjects } from "./projects";

test("only folders that hold skills count, once each, and never the home", async () => {
  const h = new TestHome();
  h.skill("global", "G");
  const b = h.project("b");
  const a = h.project("a");
  const codexOnly = h.project("codex-only");
  h.projectSkill(b, "x", "X");
  h.bareSkill(a, "y", "Y");
  mkdirSync(join(codexOnly, ".codex", "skills"), { recursive: true });
  const found = await findProjects(h.dir, [b, a, `${a}/`, h.dir, codexOnly, h.project("empty"), join(h.dir, "missing")]);
  expect(found.map((p) => [p.root, p.skillsDir])).toEqual([
    [a, join(a, ".claude/skills")],
    [b, join(b, ".agents/skills")],
    [codexOnly, join(codexOnly, ".claude/skills")],
  ]);
});

test("each layout says which tools see its skills", async () => {
  const h = new TestHome();
  const shared = h.project("shared");
  h.projectSkill(shared, "on", "on");
  h.projectSkill(shared, "off", "off");
  h.stub(".claude/skills", "on", "../../.agents/skills/on", shared);
  const bare = h.project("bare");
  h.bareSkill(bare, "one", "one");
  h.bareSkill(bare, "two", "two");
  h.stub(".codex/skills", "two", "../../.claude/skills/two", bare);
  await h.projectLock(shared, { on: "acme/repo" });

  const inventory = await loadInventory(h.dir, [shared, bare]);
  const seen = Object.fromEntries(inventory.projects.map((p) => [p.scope, Object.fromEntries([...p.reports].map(([tool, r]) => [tool, [...r.enabled].sort()]))]));
  expect(seen).toEqual({ [shared]: { claude: ["on"], codex: ["off", "on"] }, [bare]: { claude: ["one", "two"], codex: ["two"] } });
  const skills = inventory.projects.flatMap((p) => p.skills);
  expect(skills.map((s) => [s.name, s.source, s.scope])).toEqual([
    ["one", null, bare],
    ["two", null, bare],
    ["off", null, shared],
    ["on", "acme/repo", shared],
  ]);
  expect(inventory.findings).toEqual([]);
});
