import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import type { Invocation } from "../shared/contracts";
import { isMissing, readText } from "./fs";
import { listFiles } from "./hash";
import type { Lock } from "./lock";

export interface Skill {
  name: string;
  dir: string;
  description: string;
  frontmatterName: string;
  author: string;
  license: string;
  invocation: Invocation;
  /** owner/repo when the skill was installed from one, null for your own */
  source: string | null;
  /** project root, null for a global skill */
  scope: string | null;
  /** set when the folder is a link that another tool owns */
  linkTarget: string | null;
  modifiedAt: number;
  hasSkillMd: boolean;
  markdown: string[];
}

export const originText = (skill: Pick<Skill, "source">) => (skill.source === null ? "own" : `vendored (${skill.source})`);

interface Frontmatter {
  name: string;
  description: string;
  license: string;
  author: string;
  invocation: Invocation;
}

const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "");

/** a skill that both sides may not load is listed as manual, because you can still ask for it in words */
function invocationOf(read: (key: string) => unknown): Invocation {
  if (String(read("disable-model-invocation")) === "true") return "manual";
  return String(read("user-invocable")) === "false" ? "agent" : "auto";
}

export function splitFrontmatter(source: string): { head: string | null; body: string } {
  const normalized = source.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---[^\n]*\n?/.exec(normalized);
  return match ? { head: match[1]!, body: normalized.slice(match[0].length) } : { head: null, body: normalized };
}

export function parseFrontmatter(source: string): Frontmatter {
  const { head } = splitFrontmatter(source);
  if (head === null) return { name: "", description: "", license: "", author: "", invocation: "auto" };
  try {
    const data = parse(head) as Record<string, unknown> | null;
    const metadata = data?.metadata as Record<string, unknown> | undefined;
    return { name: text(data?.name), description: text(data?.description), license: text(data?.license), author: text(metadata?.author), invocation: invocationOf((key) => data?.[key]) };
  } catch {
    // agents often write an unquoted `key: value` inside the description, which is invalid yaml but readable line by line
    const line = (key: string) => text(new RegExp(`^${key}:(.*)$`, "m").exec(head)?.[1]);
    return { name: line("name"), description: line("description"), license: line("license"), author: "", invocation: invocationOf(line) };
  }
}

async function readSkill(dir: string, name: string, linkTarget: string | null): Promise<Skill> {
  const files = await listFiles(dir);
  let modifiedAt = 0;
  for (const rel of files) modifiedAt = Math.max(modifiedAt, (await stat(join(dir, rel))).mtimeMs);
  const source = await readText(join(dir, "SKILL.md"));
  const fm = parseFrontmatter(source ?? "");
  const markdown = files.filter((rel) => rel.endsWith(".md")).sort((a, b) => Number(b === "SKILL.md") - Number(a === "SKILL.md") || (a < b ? -1 : 1));
  return {
    name,
    dir,
    description: fm.description,
    frontmatterName: fm.name,
    author: fm.author,
    license: fm.license,
    invocation: fm.invocation,
    source: null,
    scope: null,
    linkTarget,
    modifiedAt: Math.round(modifiedAt),
    hasSkillMd: source !== null,
    markdown,
  };
}

/** every skill folder in skillsDir, sorted by name */
export async function scanSkills(skillsDir: string, lock: Lock, scope: string | null = null): Promise<Skill[]> {
  const entries = await readdir(skillsDir, { withFileTypes: true }).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  const skills = await Promise.all(
    entries.map(async (entry) => {
      if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) return null;
      const dir = join(skillsDir, entry.name);
      let linkTarget: string | null = null;
      if (entry.isSymbolicLink()) {
        if ((await readText(join(dir, "SKILL.md"))) === null) return null;
        linkTarget = await realpath(dir);
      }
      const skill = await readSkill(dir, entry.name, linkTarget);
      const locked = lock.skills[entry.name];
      return { ...skill, scope, source: locked ? locked.source : null };
    }),
  );
  return skills.filter((s) => s !== null).sort((a, b) => (a.name < b.name ? -1 : 1));
}
