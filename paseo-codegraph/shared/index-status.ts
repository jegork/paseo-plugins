import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const IndexJobSchema = z.object({
  kind: z.enum(["init", "sync"]),
  root: z.string(),
  logPath: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  /** null while running; -1 when the process could not start */
  exitCode: z.number().int().nullable(),
  /** the last non-empty line of the log, for a progress hint */
  lastLine: z.string(),
});

export const WorkspaceIndexSchema = z.object({
  state: z.enum(["fresh", "stale", "indexing", "not-indexed", "error"]),
  directory: z.string(),
  /** where the index lives, null when there is none */
  indexRoot: z.string().nullable(),
  /** the folder `codegraph init` or `codegraph sync` runs on for this workspace */
  target: z.string(),
  /** a worktree answered by its main checkout's index */
  servedFromMain: z.boolean(),
  lastIndexed: z.string().nullable(),
  pendingFiles: z.number().int(),
  reasons: z.array(z.string()),
  job: IndexJobSchema.nullable(),
});

export const IndexStatusesSchema = z.object({
  /** workspaces with nothing to report (no index and not in git) are absent */
  workspaces: z.record(z.string(), WorkspaceIndexSchema),
  takenAt: z.string(),
});

export type IndexJob = z.output<typeof IndexJobSchema>;
export type WorkspaceIndex = z.output<typeof WorkspaceIndexSchema>;
export type IndexStatuses = z.output<typeof IndexStatusesSchema>;
export type IndexState = WorkspaceIndex["state"];

export const indexStatusesRpc = defineRpc({
  name: "codegraph.index-statuses",
  input: z.object({ force: z.boolean().optional() }),
  output: IndexStatusesSchema,
});

export const startIndexJobRpc = defineRpc({
  name: "codegraph.index-start",
  input: z.object({ workspaceId: z.string(), kind: z.enum(["init", "sync"]) }),
  output: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), job: IndexJobSchema }), z.object({ ok: z.literal(false), reason: z.string() })]),
});

/** the fields of `codegraph status --json` the badge relies on */
const StatusJsonSchema = z.object({
  initialized: z.boolean(),
  projectPath: z.string(),
  lastIndexed: z.string().nullable(),
  pendingChanges: z.object({ added: z.number(), modified: z.number(), removed: z.number() }).optional(),
  rebuildInProgress: z.boolean().optional(),
  index: z
    .object({
      state: z.string().nullable().optional(),
      pendingRefs: z.number().optional(),
      filesNeedingReindex: z.number().optional(),
    })
    .optional(),
});

export type CodegraphStatus = z.output<typeof StatusJsonSchema>;

/** `codegraph status --json` prints one JSON object; anything else (an old CLI, a crash banner) is null */
export function parseStatusJson(stdout: string): CodegraphStatus | null {
  const start = stdout.indexOf("{");
  if (start === -1) return null;
  try {
    const parsed = StatusJsonSchema.safeParse(JSON.parse(stdout.slice(start)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface IndexHealth {
  state: "fresh" | "stale" | "indexing" | "not-indexed";
  pendingFiles: number;
  reasons: string[];
}

/**
 * Fresh means `codegraph sync` would change nothing: no added, modified or removed files, no
 * references left over from an interrupted run, and the last run finished.
 */
export function indexHealth(status: CodegraphStatus): IndexHealth {
  if (!status.initialized) return { state: "not-indexed", pendingFiles: 0, reasons: [] };
  if (status.rebuildInProgress === true) return { state: "indexing", pendingFiles: 0, reasons: ["A codegraph index run is in progress."] };
  const pending = status.pendingChanges;
  const pendingFiles = pending === undefined ? 0 : pending.added + pending.modified + pending.removed;
  const reasons: string[] = [];
  if (pendingFiles > 0) reasons.push(`${pendingFiles} ${pendingFiles === 1 ? "file has" : "files have"} changed since the last sync.`);
  const refs = status.index?.pendingRefs ?? 0;
  if (refs > 0) reasons.push(`${refs} references from an interrupted run are unresolved.`);
  const reindex = status.index?.filesNeedingReindex ?? 0;
  if (reindex > 0) reasons.push(`${reindex} ${reindex === 1 ? "file needs" : "files need"} re-indexing.`);
  const runState = status.index?.state;
  if (runState === "indexing" || runState === "partial" || runState === "failed") {
    reasons.push(`The last index run is ${runState === "indexing" ? "unfinished" : runState}; "codegraph index" rebuilds it.`);
  }
  return { state: reasons.length === 0 ? "fresh" : "stale", pendingFiles, reasons };
}

/** "now", "5m", "3h", "2d" */
export function shortAge(iso: string | null, now: number): string | null {
  if (iso === null) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** the last line worth showing from a CLI log that redraws progress with carriage returns and ANSI codes */
export function lastLogLine(log: string): string {
  const lines = log
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
    .split(/\r?\n|\r/)
    .map((line) => line.replace(/^[\s│┌└◇◆●○■▲]+/u, "").trim())
    .filter((line) => line !== "");
  return (lines[lines.length - 1] ?? "").slice(0, 200);
}

/** the tones of `WorkspaceRowBadge` */
type BadgeTone = "muted" | "success" | "warning" | "danger" | "info";

const BADGE: Record<WorkspaceIndex["state"], { icon: string; tone: BadgeTone; label: string }> = {
  fresh: { icon: "Waypoints", tone: "success", label: "synced" },
  stale: { icon: "Waypoints", tone: "warning", label: "stale" },
  indexing: { icon: "LoaderCircle", tone: "info", label: "indexing" },
  "not-indexed": { icon: "Waypoints", tone: "muted", label: "not indexed" },
  error: { icon: "TriangleAlert", tone: "danger", label: "index error" },
};

export function badgeFor(entry: WorkspaceIndex, now: number): { icon: string; tone: BadgeTone; label: string; accessibilityLabel: string } {
  const look = BADGE[entry.state];
  const age = shortAge(entry.lastIndexed, now);
  const label = (entry.state === "fresh" || entry.state === "stale") && age !== null ? `${look.label} ${age}` : look.label;
  const parts = [`CodeGraph index ${entry.state === "not-indexed" ? "missing" : entry.state}`];
  if (age !== null) parts.push(`last synced ${age === "now" ? "just now" : `${age} ago`}`);
  if (entry.servedFromMain) parts.push(`served from ${entry.indexRoot}`);
  return { ...look, label, accessibilityLabel: parts.join(", ") };
}
