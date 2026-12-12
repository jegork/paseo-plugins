import type { AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { TestHome } from "./fixtures/home";
import { loadPlaces } from "./inventory";
import { projectOf } from "./projects";
import { availableSkills, usedSkills } from "./session";

let clock = 0;
const entry = (item: AgentTimelineItem) => ({ item, timestamp: new Date(++clock * 1000).toISOString() });
const says = (text: string) => entry({ type: "user_message", text });
const calls = (name: string, detail: ToolCallDetail) => entry({ type: "tool_call", callId: `c${++clock}`, name, detail, status: "completed", error: null });
const reads = (filePath: string) => calls("read", { type: "read", filePath });
const names = (entries: ReturnType<typeof entry>[]) => usedSkills(entries, (name) => name !== "clear").map((s) => [s.name, s.count]);

describe("usedSkills", () => {
  test("knows how each agent loads a skill, newest first", () => {
    const used = names([
      calls("Skill", { type: "plain_text", label: "commit", icon: "sparkles" }),
      calls("Skill", { type: "unknown", input: { skill: "plugin:review" }, output: null }),
      reads("/Users/x/.agents/skills/tdd/SKILL.md"),
      reads("skill://research"),
      reads("/Users/x/.claude/skills/synced/docs/SKILL.md"),
      calls("Skill", { type: "plain_text", label: "commit", icon: "sparkles" }),
    ]);
    expect(used).toEqual([
      ["commit", 2],
      ["docs", 1],
      ["research", 1],
      ["tdd", 1],
      ["plugin:review", 1],
    ]);
  });

  test("a /command counts once, also when the agent then loads the skill with a tool", () => {
    const load = () => calls("Skill", { type: "plain_text", label: "commit" });
    expect(names([says("/commit fix it"), load()])).toEqual([["commit", 1]]);
    expect(names([says("/commit"), load(), load()])).toEqual([["commit", 2]]);
    expect(names([says("/commit"), says("again"), load()])).toEqual([["commit", 2]]);
    // omp puts its skills behind a prefix
    expect(names([says("/skill:commit fix it"), reads("skill://commit")])).toEqual([["commit", 1]]);
  });

  test("ignores what only looks like a skill", () => {
    expect(
      names([
        says("/clear"),
        says("see /commit for details"),
        says("/usr/local/bin is missing"),
        reads("/Users/x/.agents/skills/tdd/reference.md"),
        reads("/Users/x/skills/SKILL.md"),
        calls("edit", { type: "edit", filePath: "/Users/x/.agents/skills/tdd/SKILL.md" }),
        calls("Skill", { type: "unknown", input: null, output: null }),
        calls("Skill", { type: "plain_text", label: " " }),
      ]),
    ).toEqual([]);
  });
});

describe("availableSkills", () => {
  async function setup() {
    const h = new TestHome();
    for (const name of ["mine", "off", "vend", "twin"]) h.skill(name, `${name} at home`);
    h.lock({ vend: "acme/skills" });
    for (const name of ["mine", "vend", "twin"]) h.stub(".claude/skills", name, `../../.agents/skills/${name}`);
    h.ompIgnore("vend");
    const root = h.project("proj");
    h.projectSkill(root, "twin", "twin in the project");
    h.stub(".claude/skills", "twin", "../../.agents/skills/twin", root);
    const { global, projects } = await loadPlaces(h.dir, [root]);
    return { h, root, places: [global, ...projects] };
  }

  test("joins the session's answer with the disk", async () => {
    const { places, root } = await setup();
    const skills = availableSkills("claude", places, [
      { name: "mine", description: "session text", argumentHint: "<file>", kind: "command" },
      { name: "clear", description: "", argumentHint: "", kind: "command" },
      { name: "pdf", description: "built in", argumentHint: "", kind: "skill" },
      { name: "twin", description: "", argumentHint: "" },
    ]);
    expect(skills.map((s) => [s.name, s.kind, s.description, s.argumentHint, s.onDisk?.scope, s.command])).toEqual([
      ["mine", "own", "mine at home", "<file>", null, "mine"],
      ["pdf", "built-in", "built in", "", undefined, "pdf"],
      ["twin", "project", "twin in the project", "", root, "twin"],
      ["vend", "vendored", "vend at home", "", null, null],
    ]);
  });

  test("finds omp's skills behind their prefix", async () => {
    const { places } = await setup();
    const skills = availableSkills("omp", places, [
      { name: "skill:mine", description: "", argumentHint: "" },
      { name: "skill:bundled", description: "B", argumentHint: "" },
    ]);
    expect(skills.map((s) => [s.name, s.kind, s.command])).toEqual([
      ["bundled", "built-in", "skill:bundled"],
      ["mine", "own", "skill:mine"],
      ["off", "own", null],
      ["twin", "project", null],
    ]);
  });

  test("each agent sees its own switches, and an unknown one everything on disk", async () => {
    const { places } = await setup();
    const list = (provider: string) => availableSkills(provider, places, []).map((s) => s.name);
    expect(list("omp")).toEqual(["mine", "off", "twin"]);
    expect(list("antigravity")).toEqual(["mine", "off", "twin", "vend"]);
  });
});

test("an agent's project is the closest folder with skills, and never the home", async () => {
  const h = new TestHome();
  h.bareSkill(h.dir, "home", "H");
  const root = h.project("repo");
  h.projectSkill(root, "a", "A");
  h.projectSkill(join(root, "packages/app"), "b", "B");
  expect(await projectOf(h.dir, join(root, "packages/app/src/deep"))).toBe(join(root, "packages/app"));
  expect(await projectOf(h.dir, join(root, "packages"))).toBe(root);
  expect(await projectOf(h.dir, h.project("plain/sub"))).toBeNull();
  expect(await projectOf(h.dir, h.dir)).toBeNull();
});
