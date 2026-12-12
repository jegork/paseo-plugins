import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { lstatOrNull, readText } from "./fs";
import { contentHash, treeHash } from "./hash";
import { findPlace, findSkill, type Inventory, type Place } from "./inventory";
import { readLock, writeLock } from "./lock";
import { addToIndex, dropFromIndex, renameInIndex } from "./readme";
import type { Registry } from "./registry";
import { originText, scanSkills, type Skill } from "./skills";
import { SymlinkDir } from "./tools";

const NAME = /^[a-z0-9][a-z0-9._-]*$/;

export const placeName = (scope: string | null) => (scope === null ? "global" : basename(scope));

/** a change must be refused before it starts, because a tool that fails halfway leaves both names behind */
function assertOwnedFolder(place: Place, skill: Skill): void {
  if (skill.linkTarget !== null) throw new Error(`${skill.name} is a link to ${skill.linkTarget}, which another tool owns`);
  for (const [tool, report] of place.reports) {
    if (report.stubs.some((stub) => stub.name === skill.name && stub.target === null)) {
      throw new Error(`${tool} has its own copy of ${skill.name}; remove that copy first`);
    }
  }
}

function assertNameFree(place: Place, name: string): void {
  for (const [tool, report] of place.reports) {
    const taken = report.stubs.find((stub) => stub.name === name && stub.state !== "dangling");
    if (taken !== undefined) throw new Error(`${tool} already has another skill named ${name}`);
  }
}

/** installs a global skill, then turns it on for Claude, which the skills cli is not asked to do */
export async function installSkill(inventory: Inventory, registry: Registry, source: string, name: string): Promise<void> {
  const { global, readmeFile } = inventory;
  const existing = await lstatOrNull(join(global.skillsDir, name));
  if (existing !== null && global.lock.skills[name]?.source !== source) throw new Error(`you already have a skill named ${name}, and installing would replace it`);
  if (existing === null) assertNameFree(global, name);
  await registry.add(source, name);
  const installed = (await scanSkills(global.skillsDir, await readLock(global.lockFile))).find((s) => s.name === name);
  if (installed === undefined) throw new Error(`${source} has no skill named ${name}`);
  await global.tools.find((tool) => tool.name === "claude")?.set(name, true);
  if (existing === null) await addToIndex(readmeFile, installed);
}

export async function removeSkill(inventory: Inventory, registry: Registry, scope: string | null, name: string): Promise<void> {
  const { place, skill } = findSkill(inventory, scope, name);
  assertOwnedFolder(place, skill);
  if (scope === null && skill.source !== null) {
    await registry.remove(name);
    if ((await lstatOrNull(skill.dir)) !== null) throw new Error(`the skills cli reported success but ${skill.dir} is still there`);
  } else {
    await rm(skill.dir, { recursive: true });
    await dropLockEntry(place, name);
  }
  for (const tool of place.tools) await tool.forget(name);
  if (scope === null) await dropFromIndex(inventory.readmeFile, name);
}

async function dropLockEntry(place: Place, name: string): Promise<void> {
  const lock = await readLock(place.lockFile);
  if (lock.skills[name] === undefined) return;
  delete lock.skills[name];
  await writeLock(place.lockFile, lock, place.scope === null ? 3 : 1);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface RenameResult {
  rewrittenFiles: number;
  /** skills that still name the old one; files of other repos are never edited */
  untouchedReferences: string[];
}

/** renames an own skill along with its frontmatter, the references to it, its on/off state and its README row */
export async function renameSkill(inventory: Inventory, scope: string | null, from: string, to: string): Promise<RenameResult> {
  const { place, skill } = findSkill(inventory, scope, from);
  if (skill.source !== null) throw new Error(`${from} is ${originText(skill)}, and its repo owns the name`);
  if (!NAME.test(to)) throw new Error(`"${to}" is not a valid skill name: use lowercase letters, numbers and dashes`);
  assertOwnedFolder(place, skill);
  const dir = join(place.skillsDir, to);
  if ((await lstatOrNull(dir)) !== null) throw new Error(`a skill named ${to} already exists`);
  assertNameFree(place, to);
  const carried = [];
  for (const tool of place.tools) if (await tool.carries(from)) carried.push(tool);

  await rename(skill.dir, dir);
  const file = join(dir, "SKILL.md");
  const source = await readText(file);
  if (source !== null) {
    const next = source.replace(new RegExp(`^name:[ \\t]*(["']?)${escapeRegExp(from)}\\1[ \\t]*$`, "m"), `name: ${to}`);
    if (next !== source) await writeFile(file, next);
  }
  // a global name also reaches into projects, unless the project has its own skill with that name
  const readers = scope === null ? [place, ...inventory.projects.filter((p) => !p.skills.some((s) => s.name === from))] : [place];
  const result = await rewriteReferences(readers.flatMap((p) => p.skills.map((s) => (s === skill ? { ...s, dir } : s))), from, to);
  for (const tool of place.tools) {
    await tool.forget(from);
    if (carried.includes(tool)) await tool.restore(to);
  }
  if (scope === null) await renameInIndex(inventory.readmeFile, from, to);
  return result;
}

async function rewriteReferences(skills: Skill[], from: string, to: string): Promise<RenameResult> {
  const reference = new RegExp(`\`${escapeRegExp(from)}\`( skill\\b)`, "gi");
  const result: RenameResult = { rewrittenFiles: 0, untouchedReferences: [] };
  for (const s of skills) {
    for (const rel of s.markdown) {
      const path = join(s.dir, rel);
      const text = await readFile(path, "utf8");
      const next = text.replace(reference, `\`${to}\`$1`);
      if (next === text) continue;
      if (s.source !== null || s.linkTarget !== null) {
        result.untouchedReferences.push(s.name);
        break;
      }
      await writeFile(path, next);
      result.rewrittenFiles++;
    }
  }
  return result;
}

/** moves a skill between the home and a project, or between projects, with its on/off state and lock entry */
export async function moveSkill(inventory: Inventory, scope: string | null, name: string, target: string | null): Promise<void> {
  const { place: source, skill } = findSkill(inventory, scope, name);
  if (scope === target) throw new Error(`${name} is already there`);
  const destination = findPlace(inventory, target);
  assertOwnedFolder(source, skill);
  const dir = join(destination.skillsDir, name);
  if ((await lstatOrNull(dir)) !== null) throw new Error(`${placeName(target)} already has a skill named ${name}`);
  assertNameFree(destination, name);
  if (scope !== null && target !== null && inventory.global.skills.some((s) => s.name === name)) {
    throw new Error(`moving ${name} into ${placeName(target)} would shadow the global skill of the same name`);
  }
  const seenBy = new Set([...source.reports].filter(([, report]) => report.enabled.has(name)).map(([tool]) => tool));
  const entry = source.lock.skills[name];

  await relocate(skill.dir, dir);
  for (const tool of source.tools) await tool.forget(name);
  for (const tool of destination.tools) if (tool instanceof SymlinkDir && seenBy.has(tool.name)) await tool.set(name, true);
  if (entry !== undefined) {
    const lock = await readLock(destination.lockFile);
    const { skillFolderHash: _tree, computedHash: _content, ...kept } = entry;
    const now = new Date().toISOString();
    // the home lock records git tree ids, a project lock the skills cli's own hash
    lock.skills[name] =
      target === null ? { ...kept, skillFolderHash: await treeHash(dir), installedAt: entry.installedAt ?? now, updatedAt: now } : { ...kept, computedHash: await contentHash(dir) };
    await writeLock(destination.lockFile, lock, target === null ? 3 : 1);
    await dropLockEntry(source, name);
  }
  if (scope === null) await dropFromIndex(inventory.readmeFile, name);
  if (target === null) await addToIndex(inventory.readmeFile, skill);
}

async function relocate(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    await rm(from, { recursive: true });
  }
}
