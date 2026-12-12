import { mkdir, readdir, readlink, realpath, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type Document, isScalar, isSeq, parseDocument, YAMLSeq } from "yaml";
import { isMissing, lstatOrNull, readText } from "./fs";
import { contentHash } from "./hash";

export type StubState = "ok" | "dangling" | "foreign" | "copy" | "differing copy" | "unshared";

export interface Stub {
  name: string;
  target: string | null;
  state: StubState;
}

export interface Report {
  enabled: Set<string>;
  stubs: Stub[];
  /** names whose switch cannot be changed here, with the reason */
  locked: Map<string, string>;
}

export type ToolName = "claude" | "codex" | "omp";

/** one agent tool and the skills it can see */
export interface Tool {
  readonly name: ToolName;
  report(skills: string[]): Promise<Report>;
  set(name: string, visible: boolean): Promise<void>;
  /** whether this tool holds state of its own for the name, which a rename or move takes along with `restore` */
  carries(name: string): Promise<boolean>;
  restore(name: string): Promise<void>;
  /** drops that state without changing what other skills see */
  forget(name: string): Promise<void>;
}

const LABEL: Record<ToolName, string> = { claude: "Claude", codex: "Codex", omp: "omp" };
export const toolLabel = (name: ToolName) => LABEL[name];

/** sees a skill when <dir>/<name> links into the skills folder */
export class SymlinkDir implements Tool {
  constructor(
    readonly name: ToolName,
    private readonly dir: string,
    private readonly skillsDir: string,
  ) {}

  async report(_skills: string[]): Promise<Report> {
    const report: Report = { enabled: new Set(), stubs: [], locked: new Map() };
    const names = await readdir(this.dir).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    for (const name of names.sort()) {
      if (name.startsWith(".")) continue;
      const stub = await this.inspect(name);
      if (stub === null) continue;
      report.stubs.push(stub);
      if (stub.state === "ok") report.enabled.add(name);
      if (stub.target === null) {
        report.enabled.add(name);
        report.locked.set(name, `${LABEL[this.name]} has its own copy of this skill in ${this.dir}`);
      }
    }
    return report;
  }

  private async inspect(name: string): Promise<Stub | null> {
    const path = join(this.dir, name);
    const source = join(this.skillsDir, name);
    const info = await lstatOrNull(path);
    if (info === null) return null;
    if (!info.isSymbolicLink()) {
      if (!info.isDirectory() || (await readText(join(path, "SKILL.md"))) === null) return null;
      if ((await lstatOrNull(source)) === null) return { name, target: null, state: "unshared" };
      const same = (await contentHash(path)) === (await contentHash(source));
      return { name, target: null, state: same ? "copy" : "differing copy" };
    }
    const target = await readlink(path);
    const reached = await realpath(path).catch(() => null);
    const expected = await realpath(source).catch(() => null);
    if (reached !== null && reached === expected) return { name, target, state: "ok" };
    const lexical = isAbsolute(target) ? resolve(target) : resolve(this.dir, target);
    return { name, target, state: lexical === source && reached === null ? "dangling" : "foreign" };
  }

  async set(name: string, visible: boolean): Promise<void> {
    const path = join(this.dir, name);
    const info = await lstatOrNull(path);
    if (info !== null && !info.isSymbolicLink()) throw new Error(`${path} is not a link, so it is left alone`);
    if (!visible) {
      if (info !== null) await unlink(path);
      return;
    }
    if ((await lstatOrNull(join(this.skillsDir, name))) === null) throw new Error(`no skill named ${name} in ${this.skillsDir}`);
    if (info !== null) {
      if ((await this.inspect(name))?.state === "ok") return;
      await unlink(path);
    }
    await mkdir(this.dir, { recursive: true });
    await symlink(relative(this.dir, join(this.skillsDir, name)), path);
  }

  async carries(name: string): Promise<boolean> {
    return (await this.inspect(name))?.state === "ok";
  }

  restore(name: string): Promise<void> {
    return this.set(name, true);
  }

  forget(name: string): Promise<void> {
    return this.set(name, false);
  }
}

const CODEX_REASON = "Codex reads .agents/skills itself, so every skill there is on";

/** Codex needs no links; the ones in .codex/skills are leftovers that still move along */
export class CodexHome implements Tool {
  readonly name = "codex";
  private readonly links: SymlinkDir;

  constructor(dir: string, skillsDir: string) {
    this.links = new SymlinkDir("codex", dir, skillsDir);
  }

  async report(skills: string[]): Promise<Report> {
    const { enabled, stubs } = await this.links.report(skills);
    return { enabled: new Set([...skills, ...enabled]), stubs, locked: new Map(skills.map((name) => [name, CODEX_REASON])) };
  }

  async set(_name: string, _visible: boolean): Promise<void> {
    throw new Error(CODEX_REASON);
  }

  carries(name: string) {
    return this.links.carries(name);
  }

  restore(name: string) {
    return this.links.restore(name);
  }

  forget(name: string) {
    return this.links.forget(name);
  }
}

/** a project that keeps its skills in .claude/skills directly, with no links to toggle */
export class NativeDir implements Tool {
  constructor(
    readonly name: ToolName,
    private readonly dir: string,
  ) {}

  async report(_skills: string[]): Promise<Report> {
    const entries = await readdir(this.dir, { withFileTypes: true }).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    const names = entries.filter((e) => !e.name.startsWith(".")).map((e) => e.name);
    return { enabled: new Set(names), stubs: [], locked: new Map(names.map((name) => [name, this.reason()])) };
  }

  private reason() {
    return `${LABEL[this.name]} reads ${this.dir} directly, so a skill there is always on`;
  }

  async set(_name: string, _visible: boolean): Promise<void> {
    throw new Error(this.reason());
  }

  async carries(): Promise<boolean> {
    return false;
  }

  async restore(): Promise<void> {}

  async forget(): Promise<void> {}
}

function globMatches(pattern: string, name: string): boolean {
  if (!/[*?[]/.test(pattern)) return pattern === name;
  const source = pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  try {
    return new RegExp(`^${source}$`).test(name);
  } catch {
    return false;
  }
}

/** omp reads the skills folder itself and hides names that match `skills.ignoredSkills` in its config */
export class Omp implements Tool {
  readonly name = "omp";

  constructor(private readonly configPath: string) {}

  private async load(): Promise<Document> {
    const doc = parseDocument((await readText(this.configPath)) ?? "");
    if (doc.errors.length > 0) throw new Error(`${this.configPath}: ${doc.errors[0]!.message}`);
    return doc;
  }

  private patterns(doc: Document): string[] {
    const list = doc.getIn(["skills", "ignoredSkills"]);
    return isSeq(list) ? list.items.map((item) => String(isScalar(item) ? item.value : item)) : [];
  }

  async report(skills: string[]): Promise<Report> {
    const patterns = this.patterns(await this.load());
    const report: Report = { enabled: new Set(), stubs: [], locked: new Map() };
    for (const name of skills) {
      const hit = patterns.filter((p) => globMatches(p, name));
      if (hit.length === 0) report.enabled.add(name);
      const glob = hit.find((p) => p !== name);
      if (glob !== undefined) report.locked.set(name, `omp hides it with the pattern ${glob} in ${this.configPath}`);
    }
    return report;
  }

  async set(name: string, visible: boolean): Promise<void> {
    const doc = await this.load();
    const patterns = this.patterns(doc);
    if (visible) {
      const glob = patterns.find((p) => p !== name && globMatches(p, name));
      if (glob !== undefined) throw new Error(`omp hides ${name} with the pattern ${glob}; change it in ${this.configPath}`);
      return this.forget(name);
    }
    if (patterns.some((p) => globMatches(p, name))) return;
    let list = doc.getIn(["skills", "ignoredSkills"]);
    if (!isSeq(list)) {
      if (doc.getIn(["skills"]) == null) doc.setIn(["skills"], doc.createNode({}));
      list = new YAMLSeq();
      doc.setIn(["skills", "ignoredSkills"], list);
    }
    (list as YAMLSeq).add(doc.createNode(name));
    await this.save(doc);
  }

  async carries(name: string): Promise<boolean> {
    return this.patterns(await this.load()).some((p) => globMatches(p, name));
  }

  restore(name: string): Promise<void> {
    return this.set(name, false);
  }

  async forget(name: string): Promise<void> {
    const doc = await this.load();
    const list = doc.getIn(["skills", "ignoredSkills"]);
    if (!isSeq(list)) return;
    const kept = list.items.filter((item) => String(isScalar(item) ? item.value : item) !== name);
    if (kept.length === list.items.length) return;
    list.items = kept;
    await this.save(doc);
  }

  private async save(doc: Document): Promise<void> {
    await mkdir(dirname(this.configPath), { recursive: true, mode: 0o700 });
    // writing over an existing file keeps its mode
    await writeFile(this.configPath, doc.toString({ lineWidth: 0 }), { mode: 0o600 });
  }
}

