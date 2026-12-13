import type { AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type { AvailableSkill } from "../shared/contracts";
import type { Place } from "./inventory";
import type { Skill } from "./skills";
import type { ToolName } from "./tools";

export interface TimelineEntry {
  item: AgentTimelineItem;
  timestamp: string;
}

export interface UsedSkill {
  name: string;
  count: number;
  lastAt: string;
}

const SKILL_FILE = /(?:^|\/)skills\/(?:[^/]+\/)*?([^/]+)\/SKILL\.md$/;
const SKILL_URL = /^skill:\/\/([^/?#]+)/;
const PREFIX = /^skill:/;
const COMMAND = /^\/([A-Za-z0-9][\w.:-]*)(?:\s|$)/;

function loadedBy(tool: string, detail: ToolCallDetail): string | null {
  if (detail.type === "read") return SKILL_URL.exec(detail.filePath)?.[1] ?? SKILL_FILE.exec(detail.filePath)?.[1] ?? null;
  if (tool !== "Skill") return null;
  if (detail.type === "plain_text") return detail.label?.trim() || null;
  if (detail.type === "unknown") {
    const skill = (detail.input as { skill?: unknown } | null)?.skill;
    return typeof skill === "string" ? skill : null;
  }
  return null;
}

/**
 * The skills a chat loaded, newest first. Claude has a Skill tool, other agents read the SKILL.md file,
 * and a message that starts with /name loads one without any tool call.
 */
export function usedSkills(entries: TimelineEntry[], isSkill: (name: string) => boolean): UsedSkill[] {
  const used = new Map<string, UsedSkill>();
  let commanded: string | null = null;
  for (const { item, timestamp } of entries) {
    let name: string | null = null;
    if (item.type === "user_message") {
      const command = COMMAND.exec(item.text.trimStart())?.[1]?.replace(PREFIX, "");
      name = command !== undefined && isSkill(command) ? command : null;
      commanded = name;
    } else if (item.type === "tool_call") {
      name = loadedBy(item.name, item.detail);
      // some agents answer /name by loading the skill with a tool as well
      if (name !== null && name === commanded) {
        commanded = null;
        continue;
      }
    }
    if (name === null) continue;
    const before = used.get(name);
    used.set(name, { name, count: (before?.count ?? 0) + 1, lastAt: timestamp });
  }
  return [...used.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : a.name < b.name ? -1 : 1));
}

export interface ReportedCommand {
  name: string;
  description: string;
  argumentHint: string;
  kind?: "command" | "skill";
}

const TOOLS: readonly string[] = ["claude", "codex", "omp"] satisfies ToolName[];

const kindOf = (skill: Skill): AvailableSkill["kind"] => (skill.scope !== null ? "project" : skill.source !== null ? "vendored" : "own");

/**
 * What the agent can use: the skills its session reports, plus the ones that are switched on for it on disk.
 * The session hides skills that only the model may load, and the disk does not know built-in ones.
 */
export function availableSkills(provider: string, places: Place[], reported: ReportedCommand[]): AvailableSkill[] {
  const onDisk = new Map<string, Skill>();
  // project places come last, and a project skill hides its global twin
  for (const place of places) {
    const report = TOOLS.includes(provider) ? place.reports.get(provider as ToolName) : undefined;
    for (const skill of place.skills) if (report === undefined || report.enabled.has(skill.name)) onDisk.set(skill.name, skill);
  }
  const commands = new Map(reported.map((c) => [c.name.replace(PREFIX, ""), c] as const).filter(([name, c]) => c.kind !== "command" || onDisk.has(name)));
  const names = [...new Set([...onDisk.keys(), ...commands.keys()])].sort((a, b) => a.localeCompare(b));
  return names.map((name) => {
    const skill = onDisk.get(name);
    const command = commands.get(name);
    return {
      name,
      description: skill?.description || command?.description || "",
      argumentHint: command?.argumentHint ?? "",
      kind: skill === undefined ? "built-in" : kindOf(skill),
      source: skill?.source ?? null,
      invocation: skill?.invocation ?? null,
      onDisk: skill === undefined ? null : { scope: skill.scope },
      command: command?.name ?? null,
    };
  });
}
