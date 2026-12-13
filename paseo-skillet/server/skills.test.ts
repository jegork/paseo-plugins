import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { TestHome } from "./fixtures/home";
import { contentHash, treeHash } from "./hash";
import { readLock } from "./lock";
import { originText, scanSkills } from "./skills";

async function scan(h: TestHome) {
  const skills = await scanSkills(h.skillsDir, await readLock(h.lockFile));
  return Object.fromEntries(skills.map((s) => [s.name, s]));
}

describe("scanSkills", () => {
  test("reads every frontmatter shape skills come with", async () => {
    const h = new TestHome();
    h.skill("alpha", "does alpha things");
    h.rawSkill("folded", "---\nname: folded\ndescription: >-\n  first line\n  second line\n---\nbody\n");
    h.rawSkill("nodesc", "---\nname: nodesc\n---\nbody\n");
    h.rawSkill("renamed", "---\nname: other-name\ndescription: d\n---\n");
    h.rawSkill("plain", "no frontmatter here\n");
    h.rawSkill("badyaml", "---\nname: badyaml\ndescription: Runs with `isolate: false` and explains why. Use when tests hang.\n---\nbody\n");
    h.rawSkill("vendorish", '---\nname: vendorish\ndescription: v\nlicense: MIT\nmetadata:\n  author: acme\n  version: "1.0.0"\n---\n');
    h.rawSkill("crlf", "---\r\nname: crlf\r\ndescription: windows\r\n---\r\n");
    mkdirSync(join(h.skillsDir, "empty"));
    h.readme("| `alpha` | own | does alpha things |");

    const got = await scan(h);
    expect(Object.keys(got)).toEqual(["alpha", "badyaml", "crlf", "empty", "folded", "nodesc", "plain", "renamed", "vendorish"]);
    const seen = Object.values(got).map((s) => [s.name, s.description, s.frontmatterName, s.hasSkillMd]);
    expect(seen).toEqual([
      ["alpha", "does alpha things", "alpha", true],
      ["badyaml", "Runs with `isolate: false` and explains why. Use when tests hang.", "badyaml", true],
      ["crlf", "windows", "crlf", true],
      ["empty", "", "", false],
      ["folded", "first line second line", "folded", true],
      ["nodesc", "", "nodesc", true],
      ["plain", "", "", true],
      ["renamed", "d", "other-name", true],
      ["vendorish", "v", "vendorish", true],
    ]);
    expect([got.vendorish!.author, got.vendorish!.license]).toEqual(["acme", "MIT"]);
    expect([got.alpha!.author, got.alpha!.license]).toEqual(["", ""]);
  });

  test("knows who may load a skill, and only believes a real true or false", async () => {
    const h = new TestHome();
    const skill = (name: string, ...lines: string[]) => h.rawSkill(name, `---\nname: ${name}\ndescription: d\n${lines.map((l) => `${l}\n`).join("")}---\n`);
    skill("plain");
    skill("manual", "disable-model-invocation: true");
    skill("quoted", 'disable-model-invocation: "true"');
    skill("off", "disable-model-invocation: false", "user-invocable: true");
    skill("agent", "user-invocable: false");
    skill("neither", "disable-model-invocation: true", "user-invocable: false");
    skill("odd", "disable-model-invocation: maybe");
    // invalid yaml is read line by line
    h.rawSkill("badyaml", "---\nname: badyaml\ndescription: Runs `a: b` here: now\ndisable-model-invocation: true\n---\n");
    h.rawSkill("body", "---\nname: body\ndescription: d\n---\ndisable-model-invocation: true\n");
    const got = await scan(h);
    expect(Object.fromEntries(Object.values(got).map((s) => [s.name, s.invocation]))).toEqual({
      plain: "auto",
      manual: "manual",
      quoted: "manual",
      off: "auto",
      agent: "agent",
      neither: "manual",
      odd: "auto",
      badyaml: "manual",
      body: "auto",
    });
  });

  test("takes the origin from the lock and never lists a lock entry without a folder", async () => {
    const h = new TestHome();
    h.skill("own", "mine");
    h.skill("vend", "theirs");
    h.lock({ vend: "acme/skills", orphan: "acme/gone" });
    const got = await scan(h);
    expect(Object.values(got).map(originText)).toEqual(["own", "vendored (acme/skills)"]);
  });

  test("lists a skill that another tool links in, but not a broken link or a linked plain folder", async () => {
    const h = new TestHome();
    const elsewhere = join(h.dir, "ego");
    h.write(join(elsewhere, "SKILL.md"), "---\nname: ego\ndescription: linked\n---\n");
    mkdirSync(join(h.dir, "plain"));
    symlinkSync(elsewhere, join(h.skillsDir, "ego"));
    symlinkSync(join(h.dir, "gone"), join(h.skillsDir, "broken"));
    symlinkSync(join(h.dir, "plain"), join(h.skillsDir, "plain"));
    const got = await scan(h);
    expect(Object.keys(got)).toEqual(["ego"]);
    expect(got.ego!.linkTarget).toBe(elsewhere);
  });

  test("uses the newest file for the change time and puts SKILL.md first", async () => {
    const h = new TestHome();
    const dir = h.skill("deep", "d");
    const nested = h.file("deep", "docs/notes.md", "see the `other` skill");
    const script = h.file("deep", "scripts/run.sh", "#!/bin/sh\n");
    h.file("deep", "a.md", "a");
    for (const p of [join(dir, "SKILL.md"), script, join(dir, "a.md")]) utimesSync(p, 1_000, 1_000);
    utimesSync(nested, 2_000, 2_000);
    const { deep } = await scan(h);
    expect(deep!.modifiedAt).toBe(2_000_000);
    expect(deep!.markdown).toEqual(["SKILL.md", "a.md", "docs/notes.md"]);
  });

  test("a missing skills folder is an empty list", async () => {
    expect(await scanSkills(join(tmpdir(), "skillet-nope"), await readLock("/nope"))).toEqual([]);
  });
});

describe("readLock", () => {
  test("a missing file is an empty lock, a broken one is an error that names the file", async () => {
    expect(await readLock("/nope/lock.json")).toMatchObject({ missing: true, skills: {} });
    const h = new TestHome();
    h.write(h.lockFile, "{nope");
    await expect(readLock(h.lockFile)).rejects.toThrow(".skill-lock.json");
  });
});

describe("hashes", () => {
  test("treeHash equals what git itself computes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "skillet-tree-"));
    const write = (rel: string, content: string) => {
      mkdirSync(join(dir, rel, ".."), { recursive: true });
      writeFileSync(join(dir, rel), content);
    };
    write("SKILL.md", "---\nname: a\n---\n");
    write("scripts/run.sh", "#!/bin/sh\n");
    chmodSync(join(dir, "scripts/run.sh"), 0o755);
    write("docs/b.md", "b");
    write("docs-extra", "sorts after docs/ as a file");
    write("z.txt", "");
    symlinkSync("SKILL.md", join(dir, "link"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
    git("init", "-q");
    git("config", "core.filemode", "true");
    git("add", "-A");
    expect(await treeHash(dir)).toBe(git("write-tree"));
  });

  test("contentHash equals what the skills cli records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "skillet-content-"));
    const files = { "SKILL.md": "---\nname: x\n---\n", "references/Notes.md": "n", "references/a.md": "a", "scripts/run.sh": "#!/bin/sh\n", "node_modules/x/ignored.js": "nope" };
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(join(dir, rel, ".."), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    expect(await contentHash(dir)).toBe("f7745d966e4e14317ac7fc136676f7f9ba50daa95997697b56c67713daa7fed6");
    await expect(contentHash(join(dir, "nope"))).rejects.toThrow();
  });
});
