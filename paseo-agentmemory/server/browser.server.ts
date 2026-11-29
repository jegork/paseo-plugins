import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  BROWSE_LIMIT,
  deleteMemory,
  listSummaries,
  mergeItems,
  parseLessons,
  parseMemories,
  parseProjects,
  parseSummaries,
  projectForDirectory,
  searchMemories,
  type BrowserFailure,
} from "../shared/browser";
import { call, resolveProject, type Reply } from "./bridge.server";

function failure(reply: Extract<Reply, { ok: false }>): BrowserFailure {
  if (reply.status === null) return { state: "down" };
  if (reply.status === 401) return { state: "unauthorized" };
  return { state: "error", message: `The engine answered ${reply.status}: ${reply.message}` };
}

function firstFailure(replies: Reply[]): BrowserFailure | null {
  const failed = replies.find((reply): reply is Extract<Reply, { ok: false }> => !reply.ok);
  return failed ? failure(failed) : null;
}

const enc = encodeURIComponent;

/** Memories and lessons, ranked by the engine's search when there is a query, else newest first. */
export async function search(url: string, input: { query: string; project: string | null }) {
  const query = input.query.trim();
  const project = input.project ? `&project=${enc(input.project)}` : "";
  const [memories, lessons, sessions] = await Promise.all([
    call(url, `/agentmemory/memories?latest=true&limit=${BROWSE_LIMIT}${query ? `&q=${enc(query)}` : ""}${project}`, { method: "GET" }),
    query
      ? call(url, "/agentmemory/lessons/search", {
          method: "POST",
          body: { query, limit: BROWSE_LIMIT, ...(input.project ? { project: input.project } : {}) },
        })
      : call(url, `/agentmemory/lessons?limit=${BROWSE_LIMIT}${project}`, { method: "GET" }),
    // facets cover every session whatever the limit, so one row is enough to list the projects
    call(url, "/agentmemory/sessions?limit=1&facets=true", { method: "GET" }),
  ]);
  const failed = firstFailure([memories, lessons, sessions]);
  if (failed) return failed;
  const body = (reply: Reply) => (reply.ok ? reply.body : null);
  return {
    state: "ok" as const,
    items: mergeItems(parseMemories(body(memories)), parseLessons(body(lessons)), query !== ""),
    projects: parseProjects(body(sessions)),
  };
}

const SUMMARY_SESSIONS = 100;

export async function summaries(url: string, input: { project: string | null }) {
  const project = input.project ? `&project=${enc(input.project)}` : "";
  const reply = await call(url, `/agentmemory/sessions?limit=${SUMMARY_SESSIONS}${project}`, { method: "GET" });
  if (!reply.ok) return failure(reply);
  return { state: "ok" as const, summaries: parseSummaries(reply.body) };
}

/** Memories go through governance delete, which records an audit entry; lessons have their own delete. */
export async function remove(url: string, input: { id: string; kind: "memory" | "lesson" }) {
  const reply =
    input.kind === "memory"
      ? await call(url, "/agentmemory/governance/memories", {
          method: "DELETE",
          body: { memoryIds: [input.id], reason: "deleted in the Paseo memory browser" },
        })
      : await call(url, "/agentmemory/lessons/delete", { method: "POST", body: { lessonId: input.id } });
  if (!reply.ok) {
    // a lesson someone else deleted first
    if (input.kind === "lesson" && reply.status === 404) return { state: "ok" as const, deleted: false };
    return failure(reply);
  }
  const result = (reply.body ?? {}) as { deleted?: unknown; success?: unknown };
  const deleted = input.kind === "memory" ? typeof result.deleted === "number" && result.deleted > 0 : result.success === true;
  console.log(`agentmemory: browser deleted ${input.kind} ${input.id}: ${deleted ? "deleted" : "not found"}`);
  return { state: "ok" as const, deleted };
}

export function handleBrowser(server: PluginServerContext, url: string): void {
  server.handle(searchMemories, (input) => search(url, input));
  server.handle(listSummaries, (input) => summaries(url, input));
  server.handle(deleteMemory, (input) => remove(url, input));
  server.handle(projectForDirectory, async ({ cwd }) => ({ project: await resolveProject(cwd) }));
}
