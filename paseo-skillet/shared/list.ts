import type { FindingRow, Invocation, Overview, SkillRow, SyncStatus } from "./contracts";

export const FILTERS = ["all", "own", "vendored", "projects", "auto", "manual", "attention", "updates"] as const;
export type Filter = (typeof FILTERS)[number];
export const FILTER_LABEL: Record<Filter, string> = {
  all: "All",
  own: "Yours",
  vendored: "From repos",
  projects: "In projects",
  auto: "Automatic",
  manual: "Manual",
  attention: "Needs attention",
  updates: "Updates",
};

/** automatic is what most skills are, so only the others carry a tag */
export const INVOCATION_TAG: Record<Invocation, string | null> = { auto: null, manual: "Manual", agent: "Agent only" };
export const INVOCATION_TEXT: Record<Invocation, string> = {
  auto: "Automatic: agents load it when it fits, and you can run it yourself.",
  manual: "Manual: agents never load it by themselves, only when you run it.",
  agent: "Agent only: agents load it when it fits, but it is not offered as a command.",
};

export const skillKey = (skill: Pick<SkillRow, "scope" | "name">) => `${skill.scope ?? ""}\n${skill.name}`;

export const findingsOf = (findings: FindingRow[], skill: Pick<SkillRow, "scope" | "name">) => findings.filter((f) => f.skill === skill.name && f.project === skill.scope);

/** findings that no listed skill can show, such as a lock entry without a folder */
export function looseFindings({ findings, skills }: Pick<Overview, "findings" | "skills">): FindingRow[] {
  const listed = new Set(skills.map(skillKey));
  return findings.filter((f) => f.severity !== "info" && (f.skill === null || !listed.has(skillKey({ scope: f.project, name: f.skill }))));
}

/** info findings are worth reading on the skill itself, but they ask for nothing */
export function needsAttention(findings: FindingRow[]): Set<string> {
  return new Set(findings.filter((f) => f.severity !== "info" && f.skill !== null).map((f) => skillKey({ scope: f.project, name: f.skill! })));
}

export function matchesText(query: string, ...fields: (string | null)[]): boolean {
  const text = fields.filter(Boolean).join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export interface Group {
  key: string;
  title: string;
  skills: SkillRow[];
}

/** your own skills first, then one group per repo, then one per project */
export function groupSkills(overview: Overview, filter: Filter, query: string): Group[] {
  const attention = needsAttention(overview.findings);
  const shown = overview.skills.filter((skill) => {
    if (filter === "own" && (skill.scope !== null || skill.source !== null)) return false;
    if (filter === "vendored" && (skill.scope !== null || skill.source === null)) return false;
    if (filter === "projects" && skill.scope === null) return false;
    if (filter === "auto" && skill.invocation === "manual") return false;
    if (filter === "manual" && skill.invocation !== "manual") return false;
    if (filter === "attention" && !attention.has(skillKey(skill))) return false;
    if (filter === "updates" && !skill.outdated) return false;
    return matchesText(query, skill.name, skill.description, skill.source);
  });
  const groups = new Map<string, Group>();
  const names = new Map(overview.projects.map((p) => [p.root, p.name]));
  for (const skill of shown) {
    const [rank, id, title] = skill.scope !== null ? [2, skill.scope, names.get(skill.scope) ?? skill.scope] : skill.source !== null ? [1, skill.source, skill.source] : [0, "", "Yours"];
    const key = `${rank}${id.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { key, title, skills: [] });
    groups.get(key)!.skills.push(skill);
  }
  return [...groups.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

export function countFor(overview: Overview, filter: Filter): number {
  return groupSkills(overview, filter, "").reduce((total, group) => total + group.skills.length, 0);
}

export function ago(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

export const commandText = (name: string, args: string) => `/${name} ${args.trim()}`.trim();

export const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** says what a sync would do, so that waiting commits are not hidden behind a plain "Sync" */
export function syncLabel(status: Exclude<SyncStatus, { state: "missing" }> | undefined): string {
  if (status === undefined) return "Checking sync…";
  if (status.state === "unusable") return "Sync unavailable";
  if (status.newer.length > 0) return "Sync blocked";
  if (status.pending > 0) return `Sync ${count(status.pending, "change")}`;
  if (status.ahead > 0) return `Push ${count(status.ahead, "commit")}`;
  return status.ahead === 0 ? "Synced" : "Committed";
}
