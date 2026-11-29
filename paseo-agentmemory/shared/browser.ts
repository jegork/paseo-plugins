import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { sessionSummary } from "./bridge";

export const VIEWER_URL = "http://localhost:3113";
export const BROWSE_LIMIT = 50;

export const memoryItem = z.object({
  id: z.string(),
  kind: z.enum(["memory", "lesson"]),
  // the engine's own type, like workflow or decision; "lesson" for lessons
  type: z.string(),
  title: z.string(),
  content: z.string(),
  project: z.string().nullable(),
  date: z.string(),
});

export type MemoryItem = z.infer<typeof memoryItem>;

export const summaryItem = z.object({
  sessionId: z.string(),
  project: z.string().nullable(),
  title: z.string(),
  narrative: z.string(),
  keyDecisions: z.array(z.string()),
  concepts: z.array(z.string()),
  filesModified: z.array(z.string()),
  observationCount: z.number(),
  createdAt: z.string(),
});

export type SummaryItem = z.infer<typeof summaryItem>;

const failures = [
  z.object({ state: z.literal("down") }),
  z.object({ state: z.literal("unauthorized") }),
  z.object({ state: z.literal("error"), message: z.string() }),
] as const;

export type BrowserFailure = { state: "down" } | { state: "unauthorized" } | { state: "error"; message: string };

export const searchMemories = defineRpc({
  name: "agentmemory.browser.search",
  input: z.object({ query: z.string(), project: z.string().nullable() }),
  output: z.discriminatedUnion("state", [
    z.object({ state: z.literal("ok"), items: z.array(memoryItem), projects: z.array(z.string()) }),
    ...failures,
  ]),
});

export const listSummaries = defineRpc({
  name: "agentmemory.browser.summaries",
  input: z.object({ project: z.string().nullable() }),
  output: z.discriminatedUnion("state", [z.object({ state: z.literal("ok"), summaries: z.array(summaryItem) }), ...failures]),
});

export const deleteMemory = defineRpc({
  name: "agentmemory.browser.delete",
  input: z.object({ id: z.string(), kind: z.enum(["memory", "lesson"]) }),
  output: z.discriminatedUnion("state", [z.object({ state: z.literal("ok"), deleted: z.boolean() }), ...failures]),
});

// the project agentmemory files a directory under, so the screen can default to the focused workspace
export const projectForDirectory = defineRpc({
  name: "agentmemory.browser.project",
  input: z.object({ cwd: z.string() }),
  output: z.object({ project: z.string() }),
});

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstLine(content: string, max = 120): string {
  const line = content.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** `GET /agentmemory/memories`: `{ memories: [...] }`. */
export function parseMemories(body: unknown): MemoryItem[] {
  return list(record(body).memories).flatMap((m) => {
    const id = text(m.id);
    if (id === "") return [];
    const content = text(m.content);
    return [
      {
        id,
        kind: "memory" as const,
        type: text(m.type) || "memory",
        title: text(m.title) || firstLine(content) || id,
        content,
        project: text(m.project) || null,
        date: text(m.updatedAt) || text(m.createdAt),
      },
    ];
  });
}

/** `GET /agentmemory/lessons` and `POST /agentmemory/lessons/search`: `{ lessons: [...] }`. */
export function parseLessons(body: unknown): MemoryItem[] {
  return list(record(body).lessons).flatMap((l) => {
    const id = text(l.id);
    if (id === "" || l.deleted === true) return [];
    const content = text(l.content);
    const context = text(l.context);
    return [
      {
        id,
        kind: "lesson" as const,
        type: "lesson",
        title: firstLine(content) || id,
        content: context ? `${content}\n\nContext: ${context}` : content,
        project: text(l.project) || null,
        date: text(l.updatedAt) || text(l.createdAt),
      },
    ];
  });
}

/** Project names from `GET /agentmemory/sessions?facets=true`, most used first. */
export function parseProjects(body: unknown): string[] {
  return list(record(record(body).facets).projects)
    .map((p) => text(p.value))
    .filter((p) => p !== "");
}

/**
 * A search keeps each list's ranking and interleaves the two, so a strong lesson is not buried
 * under fifty memories; a plain listing is newest first.
 */
export function mergeItems(memories: MemoryItem[], lessons: MemoryItem[], ranked: boolean): MemoryItem[] {
  if (!ranked) return [...memories, ...lessons].sort((a, b) => b.date.localeCompare(a.date));
  const merged: MemoryItem[] = [];
  for (let i = 0; i < Math.max(memories.length, lessons.length); i++) {
    if (memories[i]) merged.push(memories[i]);
    if (lessons[i]) merged.push(lessons[i]);
  }
  return merged;
}

/** Sessions from `GET /agentmemory/sessions` that have a consolidated summary, newest summary first. */
export function parseSummaries(body: unknown): SummaryItem[] {
  return list(record(body).sessions)
    .flatMap((s) => {
      const summary = sessionSummary(s);
      const sessionId = text(s.id);
      return summary && sessionId ? [{ sessionId, project: text(s.project) || null, ...summary }] : [];
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
