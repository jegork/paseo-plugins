import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { TestHome } from "./fixtures/home";
import { readLock } from "./lock";
import { addToIndex, dropFromIndex, readIndex, regenerateIndex, renameInIndex } from "./readme";
import { scanSkills, type Skill } from "./skills";

const scan = async (h: TestHome) => scanSkills(h.skillsDir, await readLock(h.lockFile));
const read = (h: TestHome) => readFileSync(h.readmeFile, "utf8");

test("regenerating keeps sections and prose, fixes rows and adds unknown skills at the end", async () => {
  const h = new TestHome();
  h.skill("a", "A does things. More detail here.");
  h.skill("b", "b".repeat(200));
  h.skill("newbie", "Fresh skill");
  h.skill("v", "V");
  h.lock({ v: "acme/skills", b: "acme/other" });
  const head = "| Skill | Origin | What it does |\n|---|---|---|\n";
  h.write(
    h.readmeFile,
    `# Skills index\n\nIntro prose stays.\n\n## Review\n\n${head}| \`a\` | own | old text |\n| \`gone\` | own | removed skill |\n\n## Tools\n\n${head}| \`v\` | own | V |\n| \`b\` | own | B |\n| \`a\` | own | listed twice |\n`,
  );
  expect(await regenerateIndex(h.readmeFile, await scan(h))).toEqual({ added: 1, removed: 2 });
  const want = `# Skills index\n\nIntro prose stays.\n\n## Review\n\n${head}| \`a\` | own | A does things. |\n\n## Tools\n\n${head}| \`v\` | vendored (acme/skills) | V |\n| \`b\` | vendored (acme/other) | ${"b".repeat(157)}... |\n\n## Uncategorized\n\n${head}| \`newbie\` | own | Fresh skill |\n`;
  expect(read(h)).toBe(want);
  expect(await regenerateIndex(h.readmeFile, await scan(h))).toEqual({ added: 0, removed: 0 });
  expect(read(h)).toBe(want);
});

test("a new skill joins an Uncategorized section that has sections after it", async () => {
  const h = new TestHome();
  h.skill("x", "X");
  h.skill("y", "Y");
  h.write(h.readmeFile, "## Uncategorized\n\n| Skill | Origin | What it does |\n|---|---|---|\n| `x` | own | X |\n\n## Later\n\ntext\n");
  await regenerateIndex(h.readmeFile, await scan(h));
  expect(read(h)).toContain("| `x` | own | X |\n| `y` | own | Y |\n\n## Later\n\ntext\n");
});

test("project skills and linked skills are not added, and a skill that moved to a project loses its row", async () => {
  const h = new TestHome();
  h.readme("| `moved` | own | used to be global |", "| `kept` | own | written by hand |");
  const base: Skill = { name: "", dir: "", description: "d", frontmatterName: "", author: "", license: "", invocation: "auto", source: null, scope: null, linkTarget: null, modifiedAt: 0, hasSkillMd: true, markdown: [] };
  await regenerateIndex(h.readmeFile, [
    { ...base, name: "moved", scope: "/repo" },
    { ...base, name: "linked", linkTarget: "/elsewhere" },
    { ...base, name: "kept", linkTarget: "/elsewhere" },
    { ...base, name: "global" },
  ]);
  expect([...(await readIndex(h.readmeFile))!.keys()]).toEqual(["kept", "global"]);
});

test("without an index nothing is created and edits do nothing", async () => {
  const h = new TestHome();
  h.skill("a", "A");
  const [a] = await scan(h);
  expect(await readIndex(h.readmeFile)).toBeNull();
  await regenerateIndex(h.readmeFile, [a!]);
  await addToIndex(h.readmeFile, a!);
  await dropFromIndex(h.readmeFile, "a");
  await renameInIndex(h.readmeFile, "a", "b");
  expect(existsSync(h.readmeFile)).toBe(false);
});

test("rename, drop and add touch only their own row", async () => {
  const h = new TestHome();
  h.readme("| `old` | own | O |", "| `other` | own | mentions `old` |");
  h.skill("fresh", "does fresh things");
  await renameInIndex(h.readmeFile, "old", "new");
  expect(read(h)).toContain("| `new` | own | O |\n| `other` | own | mentions `old` |\n");
  await dropFromIndex(h.readmeFile, "new");
  await dropFromIndex(h.readmeFile, "absent");
  await addToIndex(h.readmeFile, (await scan(h))[0]!);
  expect([...(await readIndex(h.readmeFile))!.keys()]).toEqual(["other", "fresh"]);
  expect(read(h).endsWith("| `fresh` | own | does fresh things |\n")).toBe(true);
});
