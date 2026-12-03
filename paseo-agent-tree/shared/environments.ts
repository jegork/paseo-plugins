import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { bucketOf, isLive, rootProjectKeys, type AgentEntry } from "./tree";

export const ALL = "all";
/** live projects in no environment */
export const OTHER = "other";
const MAX_NAME = 24;

export const environmentsSchema = z.object({
  environments: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
  // project id to environment id
  projects: z.record(z.string(), z.string()).default({}),
});

export type Environments = z.output<typeof environmentsSchema>;

export const NO_ENVIRONMENTS: Environments = { environments: [], projects: {} };

export const environmentsSettings = defineSettings({ id: "environments", scope: "host", version: 1, schema: environmentsSchema });

type Edit = { readonly ok: true; readonly state: Environments } | { readonly ok: false; readonly error: string };

function nameError(state: Environments, name: string, exceptId?: string): string | null {
  if (name === "") return "Enter a name.";
  if (name.length > MAX_NAME) return `Use at most ${MAX_NAME} characters.`;
  const taken = (candidate: string) => candidate.toLowerCase() === name.toLowerCase();
  if (taken(ALL) || taken(OTHER) || state.environments.some(({ id, name: used }) => id !== exceptId && taken(used))) return `${name} is already used.`;
  return null;
}

export function addEnvironment(state: Environments, rawName: string, id: string): Edit {
  const name = rawName.trim();
  const error = nameError(state, name);
  if (error !== null) return { ok: false, error };
  return { ok: true, state: { ...state, environments: [...state.environments, { id, name }] } };
}

export function renameEnvironment(state: Environments, id: string, rawName: string): Edit {
  const name = rawName.trim();
  const error = nameError(state, name, id);
  if (error !== null) return { ok: false, error };
  return { ok: true, state: { ...state, environments: state.environments.map((entry) => (entry.id === id ? { id, name } : entry)) } };
}

export function removeEnvironment(state: Environments, id: string): Environments {
  return {
    environments: state.environments.filter((entry) => entry.id !== id),
    projects: Object.fromEntries(Object.entries(state.projects).filter(([, environment]) => environment !== id)),
  };
}

export function assignProject(state: Environments, projectId: string, id: string | null): Environments {
  const { [projectId]: _previous, ...rest } = state.projects;
  return { ...state, projects: id === null ? rest : { ...rest, [projectId]: id } };
}

/** `projectIds` maps every id the daemon uses for a project to the one assignments are stored under. */
export function environmentOf(state: Environments, projectIds: ReadonlyMap<string, string>, projectKey: string): string {
  const id = state.projects[projectIds.get(projectKey) ?? projectKey];
  return id !== undefined && state.environments.some((entry) => entry.id === id) ? id : OTHER;
}

/** The chosen environment, or all of them once it is gone. */
export function resolveEnvironment(state: Environments, chosen: string): string {
  if (state.environments.length === 0) return ALL;
  return chosen === OTHER || state.environments.some((entry) => entry.id === chosen) ? chosen : ALL;
}

/** Rows whose root belongs to the environment, so a subagent stays with the agent that started it. */
export function environmentEntries(
  entries: readonly AgentEntry[],
  at: (projectKey: string) => string,
  id: string,
): readonly AgentEntry[] {
  if (id === ALL) return entries;
  const roots = rootProjectKeys(entries);
  return entries.filter((entry) => isLive(entry) && at(roots.get(entry.agent.id) ?? entry.project.projectKey) === id);
}

export interface EnvironmentTab {
  readonly id: string;
  readonly name: string;
  /** agents that need the user */
  readonly attention: number;
}

export function environmentTabs(
  state: Environments,
  projectIds: ReadonlyMap<string, string>,
  entries: readonly AgentEntry[],
): EnvironmentTab[] {
  if (state.environments.length === 0) return [];
  const roots = rootProjectKeys(entries);
  const attention = new Map<string, number>();
  let total = 0;
  let other = false;
  for (const entry of entries) {
    if (!isLive(entry)) continue;
    const id = environmentOf(state, projectIds, roots.get(entry.agent.id) ?? entry.project.projectKey);
    if (id === OTHER) other = true;
    if (bucketOf(entry.agent) !== "attention") continue;
    total += 1;
    attention.set(id, (attention.get(id) ?? 0) + 1);
  }
  return [
    { id: ALL, name: "All", attention: total },
    ...state.environments.map(({ id, name }) => ({ id, name, attention: attention.get(id) ?? 0 })),
    ...(other ? [{ id: OTHER, name: "Other", attention: attention.get(OTHER) ?? 0 }] : []),
  ];
}
