import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { contentHash } from "../hash";

const skillMd = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

/** a fake $HOME with the layout the engine expects */
export class TestHome {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), "skillet-")));
  readonly skillsDir = join(this.dir, ".agents", "skills");
  readonly lockFile = join(this.dir, ".agents", ".skill-lock.json");
  readonly readmeFile = join(this.skillsDir, "README.md");
  readonly ompConfig = join(this.dir, ".omp", "agent", "config.yml");

  constructor() {
    mkdirSync(this.skillsDir, { recursive: true });
  }

  write(path: string, content: string, mode?: number) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode });
    return path;
  }

  skill(name: string, description: string) {
    return this.rawSkill(name, skillMd(name, description));
  }

  rawSkill(name: string, content: string) {
    this.write(join(this.skillsDir, name, "SKILL.md"), content);
    return join(this.skillsDir, name);
  }

  file(name: string, rel: string, content: string) {
    return this.write(join(this.skillsDir, name, rel), content);
  }

  lock(sources: Record<string, string>, hashes: Record<string, string> = {}) {
    const skills = Object.fromEntries(
      Object.entries(sources).map(([name, source]) => [
        name,
        {
          source,
          sourceType: "github",
          sourceUrl: `https://github.com/${source}.git`,
          skillPath: `skills/${name}/SKILL.md`,
          skillFolderHash: hashes[name] ?? "",
          installedAt: "2026-04-02T19:20:46.521Z",
          updatedAt: "2026-08-03T07:56:20.074Z",
        },
      ]),
    );
    this.write(this.lockFile, JSON.stringify({ version: 3, skills, lastSelectedAgents: ["claude-code"] }, null, 2));
  }

  /** symlink <base>/<dir>/<name> -> target, with the home as the default base */
  stub(dir: string, name: string, target: string, base = this.dir) {
    mkdirSync(join(base, dir), { recursive: true });
    symlinkSync(target, join(base, dir, name));
    return join(base, dir, name);
  }

  ompIgnore(...patterns: string[]) {
    return this.write(this.ompConfig, `skills:\n  ignoredSkills:\n${patterns.map((p) => `    - ${p}\n`).join("")}`);
  }

  readme(...rows: string[]) {
    return this.write(this.readmeFile, `# Skills index\n\n| Skill | Origin | What it does |\n|---|---|---|\n${rows.map((r) => `${r}\n`).join("")}`);
  }

  project(name: string) {
    const root = join(this.dir, name);
    mkdirSync(root, { recursive: true });
    return root;
  }

  projectSkill(root: string, name: string, description: string) {
    this.write(join(root, ".agents", "skills", name, "SKILL.md"), skillMd(name, description));
  }

  bareSkill(root: string, name: string, description: string) {
    this.write(join(root, ".claude", "skills", name, "SKILL.md"), skillMd(name, description));
  }

  async projectLock(root: string, sources: Record<string, string>) {
    const skills: Record<string, object> = {};
    for (const [name, source] of Object.entries(sources)) {
      const computedHash = await contentHash(join(root, ".agents", "skills", name)).catch(() => undefined);
      skills[name] = { source, sourceType: "github", skillPath: `skills/${name}/SKILL.md`, ...(computedHash ? { computedHash } : {}) };
    }
    this.write(join(root, "skills-lock.json"), JSON.stringify({ version: 1, skills }, null, 2));
  }
}
