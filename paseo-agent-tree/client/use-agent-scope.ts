import { useSettings } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import {
  ALL,
  environmentEntries,
  environmentOf,
  environmentsSettings,
  NO_ENVIRONMENTS,
  resolveEnvironment,
} from "../shared/environments";
import { countByBucket, mainChats, type AgentEntry } from "../shared/tree";
import type { Directory } from "./use-directory";

const empty: readonly AgentEntry[] = [];
const noProjects = new Map<string, string>();

export function useAgentScope(data: Directory | undefined, environment: string, mainOnly: boolean) {
  const settings = useSettings(environmentsSettings);
  const environments = settings.status === "ready" ? settings.values : NO_ENVIRONMENTS;
  const activeEnvironment = resolveEnvironment(environments, environment);
  const all = data?.entries ?? empty;
  const ids = data?.projectIds ?? noProjects;
  const at = useMemo(() => (key: string) => environmentOf(environments, ids, key), [environments, ids]);
  const listed = useMemo(() => (mainOnly ? mainChats(all) : all), [all, mainOnly]);
  const visible = useMemo(() => {
    if (activeEnvironment === ALL) return listed;
    // main chats are already roots; only the full tree needs to follow handoffs across projects
    return mainOnly
      ? listed.filter((entry) => at(entry.project.projectKey) === activeEnvironment)
      : environmentEntries(listed, at, activeEnvironment);
  }, [listed, mainOnly, at, activeEnvironment]);
  const totals = useMemo(() => countByBucket(visible), [visible]);
  return { environments, activeEnvironment, ids, at, all, listed, visible, totals, loading: settings.status === "loading" };
}
