import { writeFile } from "node:fs/promises";
import { readText } from "./fs";
import { originText, type Skill } from "./skills";

const TABLE_HEADER = ["| Skill | Origin | What it does |", "|---|---|---|"];
const UNCATEGORIZED = "## Uncategorized";
const MAX_DESCRIPTION = 160;
const ROW = /^\| `([^`]+)` \| ([^|]*?) \|/;

/** the index covers global skills that live in the folder; linked ones belong to another tool */
export const indexedSkills = (skills: Skill[]) => skills.filter((s) => s.scope === null && s.linkTarget === null);

/** the first sentence, or a cut description when that is too long */
function summary(description: string): string {
  const flat = description.split(/\s+/).filter(Boolean).join(" ");
  const end = flat.indexOf(". ");
  if (end > 0 && end + 1 <= MAX_DESCRIPTION) return flat.slice(0, end + 1);
  const chars = [...flat];
  return chars.length > MAX_DESCRIPTION ? `${chars.slice(0, MAX_DESCRIPTION - 3).join("")}...` : flat;
}

const row = (skill: Pick<Skill, "name" | "source" | "description">) => `| \`${skill.name}\` | ${originText(skill)} | ${summary(skill.description)} |`;

/** what the index claims, as skill name -> origin text; null when there is no index */
export async function readIndex(path: string): Promise<Map<string, string> | null> {
  const text = await readText(path);
  if (text === null) return null;
  const rows = text.split("\n").map((line) => ROW.exec(line));
  return new Map(rows.filter((m) => m !== null).map((m) => [m[1]!, m[2]!]));
}

function appendRows(lines: string[], rows: string[]): string[] {
  const at = lines.findIndex((line) => line.trim() === UNCATEGORIZED);
  if (at < 0) return [...lines, "", UNCATEGORIZED, "", ...TABLE_HEADER, ...rows];
  const next = lines.findIndex((line, i) => i > at && line.startsWith("## "));
  let end = next < 0 ? lines.length : next;
  while (end > at + 1 && lines[end - 1]!.trim() === "") end--;
  return [...lines.slice(0, end), ...rows, ...lines.slice(end)];
}

/**
 * Rewrites every row from the scanned skills. A skill stays in the section it sits in, rows of skills
 * that are gone go, new skills land under Uncategorized, and prose is kept. Does nothing without an index.
 */
export async function regenerateIndex(path: string, skills: Skill[]): Promise<{ added: number; removed: number }> {
  const text = await readText(path);
  if (text === null) return { added: 0, removed: 0 };
  const pending = new Map(indexedSkills(skills).map((s) => [s.name, s]));
  const linked = new Set(skills.filter((s) => s.scope === null && s.linkTarget !== null).map((s) => s.name));
  let removed = 0;
  let lines = text.trimEnd().split("\n").flatMap((line) => {
    const name = ROW.exec(line)?.[1];
    if (name === undefined || linked.has(name)) return [line];
    const skill = pending.get(name);
    pending.delete(name);
    if (skill === undefined) {
      removed++;
      return [];
    }
    return [row(skill)];
  });
  if (pending.size > 0) lines = appendRows(lines, [...pending.values()].map(row));
  const next = `${lines.join("\n")}\n`;
  if (next !== text) await writeFile(path, next);
  return { added: pending.size, removed };
}

async function editIndex(path: string, edit: (lines: string[]) => string[]): Promise<void> {
  const text = await readText(path);
  if (text === null) return;
  const next = edit(text.split("\n")).join("\n");
  if (next !== text) await writeFile(path, next);
}

export const renameInIndex = (path: string, from: string, to: string) =>
  editIndex(path, (lines) => lines.map((line) => (ROW.exec(line)?.[1] === from ? `| \`${to}\`${line.slice(`| \`${from}\``.length)}` : line)));

export const dropFromIndex = (path: string, name: string) => editIndex(path, (lines) => lines.filter((line) => ROW.exec(line)?.[1] !== name));

export const addToIndex = (path: string, skill: Skill) =>
  editIndex(path, (lines) => [...appendRows(lines.join("\n").trimEnd().split("\n"), [row(skill)]), ""]);
