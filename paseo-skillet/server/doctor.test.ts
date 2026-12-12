import { join } from "node:path";
import { expect, test } from "vitest";
import { TestHome } from "./fixtures/home";
import { treeHash } from "./hash";
import { loadInventory } from "./inventory";
import { cachePath } from "./upstream";

async function findings(h: TestHome, ...projects: string[]) {
  return (await loadInventory(h.dir, projects)).findings.map((f) => `${f.severity} ${f.check} ${f.skill ?? "-"}: ${f.message}`);
}

const SHARED = "../../.agents/skills";

test("a tidy home has no findings, also without an index", async () => {
  const h = new TestHome();
  h.skill("a", "A");
  h.skill("v", "V");
  h.lock({ v: "acme/skills" });
  h.stub(".claude/skills", "a", `${SHARED}/a`);
  expect(await findings(h)).toEqual([]);
  h.readme("| `a` | own | A |", "| `v` | vendored (acme/skills) | V |");
  expect(await findings(h)).toEqual([]);
});

test("broken skill files", async () => {
  const h = new TestHome();
  h.file("nomd", "notes.md", "x");
  h.rawSkill("nodesc", "---\nname: nodesc\n---\n");
  h.rawSkill("renamed", "---\nname: else\ndescription: d\n---\n");
  expect(await findings(h)).toEqual([
    "warn description nodesc: frontmatter has no description",
    "error skill-md nomd: no SKILL.md",
    'warn name-mismatch renamed: frontmatter name is "else"',
  ]);
});

test("broken links are errors, while real copies are only worth a mention when they matter", async () => {
  const h = new TestHome();
  for (const name of ["same", "changed", "a"]) h.skill(name, name);
  h.stub(".claude/skills", "gone", `${SHARED}/gone`);
  h.stub(".claude/skills", "other", `${SHARED}/a`);
  const md = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
  h.write(join(h.dir, ".claude/skills/same/SKILL.md"), md("same", "same"));
  h.write(join(h.dir, ".claude/skills/changed/SKILL.md"), md("changed", "older"));
  h.write(join(h.dir, ".claude/skills/solo/SKILL.md"), md("solo", "only claude"));
  h.write(join(h.dir, ".claude/skills/synced/inner/SKILL.md"), md("inner", "kept by claude.ai"));
  expect(await findings(h)).toEqual([
    "warn stub changed: claude: a separate copy that differs from the shared skill",
    `error stub gone: claude: dangling symlink -> ${SHARED}/gone`,
    `error stub other: claude: symlink to something else -> ${SHARED}/a`,
    "info stub solo: claude: a skill only this tool has",
  ]);
});

test("references to unknown skills weigh less in files you do not own", async () => {
  const h = new TestHome();
  h.rawSkill("a", "---\nname: a\ndescription: A\n---\nload the `missing` skill, then the `b` Skill. Not `Skill` here, nor `this` skillful one.\n");
  h.file("a", "docs/more.md", "see the `also-missing` skill\n");
  h.skill("b", "B");
  h.rawSkill("v", "---\nname: v\ndescription: V\n---\nuse the `sibling` skill\n");
  h.lock({ v: "acme/skills" });
  h.write(join(h.dir, "elsewhere/linked/SKILL.md"), "---\nname: linked\ndescription: L\nlicense: MIT\n---\nuse the `sibling` skill\n");
  h.stub(".agents/skills", "linked", join(h.dir, "elsewhere/linked"));
  expect(await findings(h)).toEqual([
    "warn xref a: references unknown skills: also-missing, missing",
    "info xref linked: references unknown skills: sibling",
    "info xref v: references unknown skills: sibling",
  ]);
});

test("index rows that disagree with the disk", async () => {
  const h = new TestHome();
  for (const name of ["a", "b", "c"]) h.skill(name, name);
  h.lock({ c: "acme/skills" });
  h.readme("| `a` | own | A |", "| `c` | own | C |", "| `zz` | own | gone |");
  expect(await findings(h)).toEqual([
    "warn readme b: README missing `b`",
    'warn readme c: README origin for `c` is "own", disk says "vendored (acme/skills)"',
    "warn readme -: README lists `zz` which does not exist",
  ]);
});

test("a row for a skill that links elsewhere is allowed, but not asked for", async () => {
  const h = new TestHome();
  for (const name of ["listed", "unlisted"]) {
    h.write(join(h.dir, `elsewhere/${name}/SKILL.md`), `---\nname: ${name}\ndescription: L\n---\n`);
    h.stub(".agents/skills", name, join(h.dir, "elsewhere", name));
  }
  h.readme("| `listed` | own | L |");
  expect(await findings(h)).toEqual([]);
});

test("lock entries without a folder, changed folders and updates upstream", async () => {
  const h = new TestHome();
  for (const name of ["same", "changed", "stale"]) h.skill(name, name);
  const [same, stale] = await Promise.all(["same", "stale"].map((name) => treeHash(join(h.skillsDir, name))));
  h.lock({ same: "acme/a", changed: "acme/a", stale: "acme/a", ghost: "acme/ghost" }, { same: same!, changed: "0".repeat(40), stale: stale! });
  h.write(
    cachePath(h.dir),
    JSON.stringify({ version: 1, repos: { "acme/a": { fetchedAt: "2026-12-01T00:00:00Z", trees: { "skills/same": same, "skills/changed": "0".repeat(40), "skills/stale": "2".repeat(40) }, skills: [] } } }),
  );
  expect(await findings(h)).toEqual([
    "warn lock-orphan -: lock entry `ghost` (acme/ghost) has no folder",
    "info drift changed: folder differs from the lock file: edited locally, or rewritten by pnpx skills on install",
    `info outdated stale: upstream changed: lock ${stale!.slice(0, 7)}, upstream 2222222`,
  ]);
});

test("own skills with vendor markers look untracked", async () => {
  const h = new TestHome();
  h.rawSkill("untracked", "---\nname: untracked\ndescription: U\nlicense: MIT\nmetadata:\n  author: vercel\n---\n");
  h.rawSkill("tracked", "---\nname: tracked\ndescription: T\nlicense: MIT\n---\n");
  h.lock({ tracked: "acme/skills" });
  expect(await findings(h)).toEqual([expect.stringMatching(/^warn provenance untracked: looks vendored \(author vercel, license MIT\)/)]);
});

test("project findings name their project, and a broken project does not hide the rest", async () => {
  const h = new TestHome();
  h.skill("web-perf", "global one");
  const root = h.project("src/proj");
  h.projectSkill(root, "web-perf", "project one");
  h.projectSkill(root, "edited", "E");
  await h.projectLock(root, { "web-perf": "acme/repo", edited: "acme/repo", ghost: "acme/ghost" });
  h.write(join(root, ".agents/skills/edited/extra.md"), "more\n");
  h.stub(".claude/skills", "dangling", `${SHARED}/dangling`, root);
  const broken = h.project("src/broken");
  h.projectSkill(broken, "x", "X");
  h.write(join(broken, "skills-lock.json"), "{ nope");
  expect(await findings(h, root, broken, h.project("src/none"))).toEqual([
    expect.stringContaining("error project -: "),
    `error stub dangling: claude: dangling symlink -> ${SHARED}/dangling`,
    "warn lock-orphan -: lock entry `ghost` (acme/ghost) has no folder",
    "info drift edited: folder differs from skills-lock.json: edited locally, or the lock is stale",
    "error shadow web-perf: shadows the global skill of the same name",
  ]);
  const inventory = await loadInventory(h.dir, [root, broken]);
  expect(inventory.projects.map((p) => p.scope)).toEqual([root]);
  expect(inventory.findings.map((f) => f.project)).toEqual([broken, root, root, root, root]);
});
