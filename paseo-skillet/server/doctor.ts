import { join } from "node:path";
import { readText } from "./fs";
import { contentHash, treeHash } from "./hash";
import type { Inventory, Place } from "./inventory";
import { indexedSkills, readIndex } from "./readme";
import { originText, type Skill } from "./skills";
import type { Stub } from "./tools";

export type Severity = "info" | "warn" | "error";

export interface Finding {
  check: "skill-md" | "description" | "name-mismatch" | "stub" | "xref" | "readme" | "lock-orphan" | "drift" | "provenance" | "shadow" | "outdated" | "project";
  severity: Severity;
  skill: string | null;
  project: string | null;
  message: string;
}

type World = Omit<Inventory, "findings">;

const FULL_HASH = 40;
const XREF = /`([a-z0-9][a-z0-9._-]*)` skill\b/gi;

function skillFiles({ skills, scope }: Place): Finding[] {
  return skills.flatMap((s) => {
    const base = { skill: s.name, project: scope };
    const out: Finding[] = [];
    if (!s.hasSkillMd) out.push({ ...base, check: "skill-md", severity: "error", message: "no SKILL.md" });
    else if (s.description === "") out.push({ ...base, check: "description", severity: "warn", message: "frontmatter has no description" });
    if (s.frontmatterName !== "" && s.frontmatterName !== s.name) out.push({ ...base, check: "name-mismatch", severity: "warn", message: `frontmatter name is "${s.frontmatterName}"` });
    return out;
  });
}

const STUB: Record<Stub["state"], [Severity, string] | null> = {
  ok: null,
  copy: null,
  dangling: ["error", "dangling symlink"],
  foreign: ["error", "symlink to something else"],
  "differing copy": ["warn", "a separate copy that differs from the shared skill"],
  unshared: ["info", "a skill only this tool has"],
};

function stubs({ reports, scope }: Place): Finding[] {
  return [...reports].flatMap(([tool, report]) =>
    report.stubs.flatMap(({ name, state, target }): Finding[] => {
      const known = STUB[state];
      if (known === null) return [];
      return [{ check: "stub", severity: known[0], skill: name, project: scope, message: `${tool}: ${known[1]}${target === null ? "" : ` -> ${target}`}` }];
    }),
  );
}

async function xrefs(skills: Skill[]): Promise<Finding[]> {
  const known = new Set(skills.map((s) => s.name));
  const found = await Promise.all(
    skills.map(async (s): Promise<Finding[]> => {
      const missing = new Set<string>();
      for (const rel of s.markdown) {
        for (const [, name] of ((await readText(join(s.dir, rel))) ?? "").matchAll(XREF)) if (!known.has(name!)) missing.add(name!);
      }
      if (missing.size === 0) return [];
      // another repo's skills often name siblings you did not install
      const severity = s.source === null && s.linkTarget === null ? "warn" : "info";
      return [{ check: "xref", severity, skill: s.name, project: s.scope, message: `references unknown skills: ${[...missing].sort().join(", ")}` }];
    }),
  );
  return found.flat();
}

async function readmeIndex(path: string, skills: Skill[]): Promise<Finding[]> {
  const listed = await readIndex(path);
  if (listed === null) return [];
  const base = { check: "readme", severity: "warn", project: null } as const;
  const out: Finding[] = [];
  for (const s of skills) {
    const origin = listed.get(s.name);
    if (origin === undefined) out.push({ ...base, skill: s.name, message: `README missing \`${s.name}\`` });
    else if (origin !== originText(s)) out.push({ ...base, skill: s.name, message: `README origin for \`${s.name}\` is "${origin}", disk says "${originText(s)}"` });
  }
  const onDisk = new Set(skills.map((s) => s.name));
  for (const name of [...listed.keys()].sort()) if (!onDisk.has(name)) out.push({ ...base, skill: null, message: `README lists \`${name}\` which does not exist` });
  return out;
}

function lockOrphans({ lock, skills, scope }: Place): Finding[] {
  const onDisk = new Set(skills.map((s) => s.name));
  return Object.entries(lock.skills)
    .filter(([name]) => !onDisk.has(name))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, entry]) => ({ check: "lock-orphan", severity: "warn", skill: null, project: scope, message: `lock entry \`${name}\` (${entry.source}) has no folder` }));
}

async function drift({ lock, skills, scope }: Place): Promise<Finding[]> {
  const found = await Promise.all(
    skills.map(async (s): Promise<Finding[]> => {
      const entry = lock.skills[s.name];
      if (entry === undefined || s.linkTarget !== null) return [];
      const base = { check: "drift", severity: "info", skill: s.name, project: scope } as const;
      if (scope !== null) {
        if (!entry.computedHash || entry.computedHash === (await contentHash(s.dir))) return [];
        return [{ ...base, message: "folder differs from skills-lock.json: edited locally, or the lock is stale" }];
      }
      if (entry.skillFolderHash?.length !== FULL_HASH || entry.skillFolderHash === (await treeHash(s.dir))) return [];
      return [{ ...base, message: "folder differs from the lock file: edited locally, or rewritten by pnpx skills on install" }];
    }),
  );
  return found.flat();
}

/** own skills with vendor markers were most likely installed before the lock file tracked them */
function provenance({ skills }: Place): Finding[] {
  return skills.flatMap((s): Finding[] => {
    const markers = [s.author && `author ${s.author}`, s.license && `license ${s.license}`].filter(Boolean);
    if (s.source !== null || s.linkTarget !== null || markers.length === 0) return [];
    return [{ check: "provenance", severity: "warn", skill: s.name, project: null, message: `looks vendored (${markers.join(", ")}) but is not in the lock file; install it again from its repo to track it` }];
  });
}

function shadows(global: Place, { skills, scope }: Place): Finding[] {
  const names = new Set(global.skills.map((s) => s.name));
  return skills.filter((s) => names.has(s.name)).map((s) => ({ check: "shadow", severity: "error", skill: s.name, project: scope, message: "shadows the global skill of the same name" }));
}

function outdated({ global, upstream }: World): Finding[] {
  return global.skills.flatMap((s): Finding[] => {
    const state = upstream.get(s.name);
    if (state?.state !== "outdated") return [];
    const locked = global.lock.skills[s.name]?.skillFolderHash ?? "";
    return [{ check: "outdated", severity: "info", skill: s.name, project: null, message: `upstream changed: lock ${locked.slice(0, 7)}, upstream ${state.upstream.slice(0, 7)}` }];
  });
}

export async function runDoctor(world: World): Promise<Finding[]> {
  const { global, projects, readmeFile } = world;
  const all = [global, ...projects];
  return [
    ...all.flatMap(skillFiles),
    ...all.flatMap(stubs),
    ...(await xrefs(all.flatMap((p) => p.skills))),
    ...(await readmeIndex(readmeFile, indexedSkills(global.skills))),
    ...all.flatMap(lockOrphans),
    ...(await Promise.all(all.map(drift))).flat(),
    ...provenance(global),
    ...projects.flatMap((p) => shadows(global, p)),
    ...outdated(world),
  ];
}
