import { isAbsolute, relative } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { indexHealth, parseStatusJson, type IndexStatuses, type indexStatusesRpc, type WorkspaceIndex } from "../shared/index-status";
import { checkoutRoot, exec, firstLine, resolveIndexRoot } from "./cli";
import { jobFor, onJobFinished } from "./index-job";

/** the sidebar renders every few minutes at most, and a status call scans the project's files */
const STATUS_TTL_MS = 3 * 60_000;

interface Cached<T> {
  at: number;
  value: Promise<T>;
}

function cached<T>(entries: Map<string, Cached<T>>, key: string, force: boolean, load: () => Promise<T>): Promise<T> {
  const hit = entries.get(key);
  if (!force && hit !== undefined && Date.now() - hit.at < STATUS_TTL_MS) return hit.value;
  const value = load();
  entries.set(key, { at: Date.now(), value });
  value.catch(() => entries.delete(key));
  return value;
}

interface Location {
  indexRoot: string | null;
  /** the git checkout an init would index: the main checkout for a worktree, null outside git */
  checkout: string | null;
}

interface RootStatus {
  ok: boolean;
  error: string;
  lastIndexed: string | null;
  health: ReturnType<typeof indexHealth>;
}

const locations = new Map<string, Cached<Location>>();
const statuses = new Map<string, Cached<RootStatus>>();

// a finished job changes the index of its root, and an init turns "no index" into one for every
// workspace of the checkout; the root may be spelled through another symlink, so drop everything
onJobFinished(() => {
  statuses.clear();
  locations.clear();
});

export async function locate(directory: string): Promise<Location> {
  const [indexRoot, checkout] = await Promise.all([resolveIndexRoot(directory), checkoutRoot(directory)]);
  return { indexRoot, checkout };
}

function isWithin(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function readStatus(root: string): Promise<RootStatus> {
  // status takes the project as an argument and rejects -p
  const out = await exec("codegraph", ["status", "--json", root], { cwd: root });
  const parsed = out.code === 0 ? parseStatusJson(out.stdout) : null;
  if (parsed === null) {
    const error = out.code === 0 ? "codegraph status printed no JSON." : `codegraph status: ${firstLine(out.stderr)}`;
    return { ok: false, error, lastIndexed: null, health: { state: "not-indexed", pendingFiles: 0, reasons: [] } };
  }
  return { ok: true, error: "", lastIndexed: parsed.lastIndexed, health: indexHealth(parsed) };
}

/** what the badge says about one workspace directory; null when there is nothing to say */
export async function workspaceIndex(directory: string, force = false): Promise<WorkspaceIndex | null> {
  const { indexRoot, checkout } = await cached(locations, directory, force, () => locate(directory));
  if (indexRoot === null && checkout === null) return null;
  const target = indexRoot ?? (checkout as string);
  const job = await jobFor(target);
  const running = job !== null && job.finishedAt === null;
  const base = { directory, indexRoot, target, servedFromMain: indexRoot !== null && !isWithin(directory, indexRoot), job };
  if (indexRoot === null) {
    const failed = job !== null && job.exitCode !== null && job.exitCode !== 0;
    return {
      ...base,
      state: running ? "indexing" : failed ? "error" : "not-indexed",
      lastIndexed: null,
      pendingFiles: 0,
      reasons: failed ? [`codegraph init exited with ${job.exitCode}. Its log: ${job.logPath}`] : [],
    };
  }
  const status = await cached(statuses, indexRoot, force && !running, () => readStatus(indexRoot));
  if (running) return { ...base, state: "indexing", lastIndexed: status.lastIndexed, pendingFiles: status.health.pendingFiles, reasons: [] };
  if (!status.ok) return { ...base, state: "error", lastIndexed: null, pendingFiles: 0, reasons: [status.error] };
  const reasons = [...status.health.reasons];
  if (job !== null && job.exitCode !== 0) reasons.push(`codegraph ${job.kind} exited with ${job.exitCode}. Its log: ${job.logPath}`);
  // an initialized index that `status` calls uninitialized is a broken database, not a missing one
  const state = status.health.state === "not-indexed" ? "error" : status.health.state;
  return { ...base, state, lastIndexed: status.lastIndexed, pendingFiles: status.health.pendingFiles, reasons };
}

export async function indexStatuses({ force }: RpcInput<typeof indexStatusesRpc>, context: PluginHandlerContext): Promise<IndexStatuses> {
  const page = await context.paseo.workspaces.list();
  const workspaces: Record<string, WorkspaceIndex> = {};
  await Promise.all(
    page.entries.map(async (workspace) => {
      if (workspace.archivingAt !== null && workspace.archivingAt !== undefined) return;
      const entry = await workspaceIndex(workspace.workspaceDirectory ?? workspace.projectRootPath, force === true);
      if (entry !== null) workspaces[workspace.id] = entry;
    }),
  );
  return { workspaces, takenAt: new Date().toISOString() };
}

/** test hook: forget every cached location and status */
export function clearIndexStatusCache(): void {
  locations.clear();
  statuses.clear();
}
