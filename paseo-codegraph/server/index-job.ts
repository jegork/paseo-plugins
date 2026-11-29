import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, realpathSync, writeSync } from "node:fs";
import { appendFile, open } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, parse } from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { type PluginHandlerContext, spawnProcess } from "@getpaseo/plugin/server";
import { lastLogLine, type IndexJob, type startIndexJobRpc } from "../shared/index-status";
import { checkoutRoot, resolveIndexRoot } from "./cli";

export type JobKind = IndexJob["kind"];

type Plan = { ok: true; root: string } | { ok: false; reason: string };

const jobs = new Map<string, Omit<IndexJob, "lastLine">>();
const finishedListeners = new Set<(root: string) => void>();

export function onJobFinished(listener: (root: string) => void): () => void {
  finishedListeners.add(listener);
  return () => finishedListeners.delete(listener);
}

/** git and the index lookup can name one folder through different symlinks (/var and /private/var) */
function key(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
}

function running(root: string): boolean {
  const job = jobs.get(key(root));
  return job !== undefined && job.finishedAt === null;
}

/**
 * Where a job for `directory` would run, or why it may not. An init indexes the git checkout the
 * workspace belongs to (the main checkout for a worktree) and never a folder outside git, the home
 * directory or a filesystem root; a sync needs an existing index.
 */
export async function planJob(kind: JobKind, directory: string): Promise<Plan> {
  const indexRoot = await resolveIndexRoot(directory);
  if (kind === "sync") {
    if (indexRoot === null) return { ok: false, reason: `${directory} has no CodeGraph index to sync.` };
    if (running(indexRoot)) return { ok: false, reason: `CodeGraph is already working on ${indexRoot}.` };
    return { ok: true, root: indexRoot };
  }
  if (indexRoot !== null) return { ok: false, reason: `${directory} is already indexed at ${indexRoot}.` };
  const root = await checkoutRoot(directory);
  if (root === null) return { ok: false, reason: `${directory} is not inside a git project, so it is not indexed.` };
  if (root === homedir() || root === parse(root).root) return { ok: false, reason: `Refusing to index ${root}: it is the home directory or a filesystem root.` };
  if (running(root)) return { ok: false, reason: `CodeGraph is already indexing ${root}.` };
  return { ok: true, root };
}

export function logPathFor(root: string, kind: JobKind): string {
  const hash = createHash("sha1").update(root).digest("hex").slice(0, 8);
  return join(tmpdir(), "paseo-codegraph", `${basename(root)}-${hash}-${kind}.log`);
}

async function tail(path: string): Promise<string> {
  try {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const length = Math.min(size, 4096);
      const buffer = Buffer.alloc(length);
      await file.read(buffer, 0, length, size - length);
      return lastLogLine(buffer.toString("utf8"));
    } finally {
      await file.close();
    }
  } catch {
    return "";
  }
}

export async function jobFor(root: string): Promise<IndexJob | null> {
  const job = jobs.get(key(root));
  if (job === undefined) return null;
  return { ...job, lastLine: await tail(job.logPath) };
}

function finish(root: string, exitCode: number): void {
  const job = jobs.get(key(root));
  if (job === undefined || job.finishedAt !== null) return;
  jobs.set(key(root), { ...job, finishedAt: new Date().toISOString(), exitCode });
  for (const listener of finishedListeners) listener(root);
}

/**
 * Starts `codegraph init` or `codegraph sync` detached from the plugin process, with its output in
 * a log file, so a plugin reload or daemon restart does not stop a long first index.
 */
export async function startJob(kind: JobKind, directory: string): Promise<{ ok: true; job: IndexJob } | { ok: false; reason: string }> {
  const plan = await planJob(kind, directory);
  if (!plan.ok) return plan;
  const { root } = plan;
  const logPath = logPathFor(root, kind);
  mkdirSync(join(tmpdir(), "paseo-codegraph"), { recursive: true });
  const fd = openSync(logPath, "w");
  // -y: no prompts can be answered from here; it takes codegraph's defaults
  const args = kind === "init" ? ["init", "-y", root] : ["sync", root];
  writeSync(fd, `$ codegraph ${args.join(" ")}\n`);
  jobs.set(key(root), { kind, root, logPath, startedAt: new Date().toISOString(), finishedAt: null, exitCode: null });
  try {
    const child = spawnProcess("codegraph", args, {
      cwd: root,
      detached: true,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, NO_COLOR: "1" },
    });
    child.on("error", (error) => {
      void appendFile(logPath, `\n${error.message}\n`).catch(() => {});
      finish(root, -1);
    });
    child.on("exit", (code) => finish(root, code ?? -1));
    child.unref();
  } finally {
    // the child got its own copy of the descriptor when it was spawned
    closeSync(fd);
  }
  console.log(JSON.stringify({ event: "codegraph.index_job.started", kind, root, logPath }));
  return { ok: true, job: { ...(jobs.get(key(root)) as Omit<IndexJob, "lastLine">), lastLine: "" } };
}

export async function startIndexJob({ workspaceId, kind }: RpcInput<typeof startIndexJobRpc>, context: PluginHandlerContext): Promise<RpcOutput<typeof startIndexJobRpc>> {
  const handle = context.paseo.workspaces.ref(workspaceId);
  await handle.refresh();
  if (handle.directory === null) return { ok: false, reason: "The workspace directory is unknown." };
  return startJob(kind, handle.directory);
}
