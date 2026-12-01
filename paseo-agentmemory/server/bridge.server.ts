import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import type { PluginHookContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  collectObservations,
  configFromEnv,
  formatRecall,
  needsOlder,
  providerId,
  recallQuery,
  resolveSecret,
  sessionSummary,
  withRecall,
  type BridgeConfig,
  type Observation,
  type SearchHit,
  type TimelineCursor,
  type TimelineEntry,
} from "../shared/bridge";

const run = promisify(execFile);
const REQUEST_TIMEOUT_MS = 3_000;

/**
 * Resolves the project name for a checkout via `--git-common-dir` so linked git
 * worktrees map to the main repository instead of the worktree folder name.
 * Falls back to `basename(cwd)` outside git repos.
 */
export async function resolveProject(cwd: string): Promise<string> {
  const explicit = process.env.AGENTMEMORY_PROJECT_NAME?.trim();
  if (explicit) return explicit;
  try {
    const { stdout } = await run("git", ["rev-parse", "--git-common-dir"], { cwd, timeout: 500, encoding: "utf8" });
    const raw = stdout.trim();
    if (raw !== "") {
      const commonDir = resolve(cwd, raw);
      const name = basename(commonDir);
      const repo = name === ".git" ? basename(dirname(commonDir)) : name.replace(/\.git$/, "");
      if (repo !== "") return repo;
    }
  } catch {
    // not a git checkout, or git is missing; fall back to the directory name
  }
  return basename(cwd);
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

// read per request: the engine writes its secret file on first start, possibly after this plugin
function secretFor(url: string): string | undefined {
  return resolveSecret(url, process.env, readText, homedir());
}

function headers(url: string): Record<string, string> {
  const secret = secretFor(url);
  return secret ? { "Content-Type": "application/json", Authorization: `Bearer ${secret}` } : { "Content-Type": "application/json" };
}

// global fetch goes through undici, whose setTypeOfService EINVAL bug crashes
// Paseo's bundled node (v24.20.0) on every HTTP/1 request on this machine
/** test seam: the only outbound HTTP path in this plugin */
export async function request(url: string, path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<unknown> {
  const reply = await call(url, path, init);
  if (reply.ok) return reply.body;
  // the hooks swallow failures too: memory must never block the agent
  console.warn(reply.status !== null ? `agentmemory ${path} -> ${reply.status}` : `agentmemory ${path} failed: ${reply.message}`);
  return null;
}

/** `status` is null when nothing answered: refused, timed out, or the connection broke. */
export type Reply = { ok: true; body: unknown } | { ok: false; status: number | null; message: string };

/** Like `request`, but says why a call failed; a 2xx body that is not JSON comes back as null. */
export async function call(url: string, path: string, init: { method: "GET" | "POST" | "DELETE"; body?: unknown }): Promise<Reply> {
  const target = new URL(`${url}${path}`);
  const body = init.body !== undefined ? JSON.stringify(init.body) : undefined;
  try {
    const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>();
    const req = httpRequest(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        method: init.method,
        path: `${target.pathname}${target.search}`,
        headers: { ...headers(url), ...(body !== undefined ? { "Content-Length": Buffer.byteLength(body) } : {}) },
      },
      resolve,
    );
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error(`timeout after ${REQUEST_TIMEOUT_MS}ms`)));
    req.on("error", reject);
    req.end(body);
    const response = await promise;
    const status = response.statusCode ?? 0;
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    if (status < 200 || status >= 300) return { ok: false, status, message: errorText(text) || `HTTP ${status}` };
    try {
      return { ok: true, body: JSON.parse(text) as unknown };
    } catch {
      return { ok: true, body: null };
    }
  } catch (error) {
    return { ok: false, status: null, message: error instanceof Error ? error.message : String(error) };
  }
}

// the engine answers errors as { error: "..." }
function errorText(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : "";
  } catch {
    return "";
  }
}

async function post(url: string, path: string, body: unknown): Promise<void> {
  await request(url, path, { method: "POST", body });
}

const TIMELINE_PAGE_SIZE = 200;
const TIMELINE_MAX_PAGES = 10;

/** The tail of an agent's timeline, paged back until it reaches what `cursor` already covers. */
export async function fetchTail(
  paseo: PluginHookContext["paseo"],
  agentId: string,
  cursor: TimelineCursor | null,
): Promise<{ epoch: string; entries: TimelineEntry[] }> {
  const timeline = paseo.agents.ref(agentId).timeline;
  const tail = await timeline.refetch({ direction: "tail", limit: TIMELINE_PAGE_SIZE });
  if (tail.error) throw new Error(tail.error);
  let entries = tail.entries as TimelineEntry[];
  let page = tail;
  for (let pages = 1; pages < TIMELINE_MAX_PAGES && page.hasOlder && page.startCursor && needsOlder(entries, tail.epoch, cursor); pages++) {
    page = await timeline.refetch({ direction: "before", cursor: page.startCursor, limit: TIMELINE_PAGE_SIZE });
    if (page.error || page.epoch !== tail.epoch) break;
    const oldest = entries[0]?.seqStart ?? Infinity;
    entries = [...(page.entries as TimelineEntry[]).filter((entry) => entry.seqStart < oldest), ...entries];
  }
  return { epoch: tail.epoch, entries };
}

// consolidation runs after the session ends and takes a while; check back with backoff
const SUMMARY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000, 600_000];

export function createBridge(server: PluginServerContext, config: BridgeConfig = configFromEnv(process.env)) {
  const cursors = new Map<string, TimelineCursor>();
  // turns are reported off the hook's critical path, one at a time per agent so observations stay in order
  const queues = new Map<string, Promise<void>>();

  async function captures(provider: string): Promise<BridgeConfig | null> {
    return config.providers.includes(providerId(provider)) ? config : null;
  }

  server.before("agent.create", async ({ request: create }) => {
    const prefs = await captures(create.config.provider);
    if (!prefs) return;
    const project = await resolveProject(create.config.cwd);
    const query = recallQuery({ title: create.config.title, cwd: create.config.cwd, project });
    if (query === "") return;
    const result = (await request(prefs.url, "/agentmemory/search", {
      method: "POST",
      body: { query, limit: 8 },
    })) as { results?: SearchHit[] } | null;
    const block = formatRecall(result?.results ?? []);
    if (block === null) return;
    console.log(`agentmemory: recalled context for "${query}"`);
    return { ...create, config: { ...create.config, systemPrompt: withRecall(create.config.systemPrompt, block) } };
  });

  server.on("agent.created", async ({ agent }) => {
    const prefs = await captures(agent.provider);
    if (!prefs) return;
    await post(prefs.url, "/agentmemory/session/start", {
      sessionId: agent.id,
      project: await resolveProject(agent.cwd),
      cwd: agent.cwd,
    });
  });

  server.on("agent.turn_ended", async ({ agent }, context) => {
    const prefs = await captures(agent.provider);
    if (!prefs) return;
    const next = (queues.get(agent.id) ?? Promise.resolve()).then(() => reportTurn(agent, prefs, context));
    queues.set(agent.id, next);
    void next.finally(() => {
      if (queues.get(agent.id) === next) queues.delete(agent.id);
    });
  });

  async function reportTurn(agent: { id: string; cwd: string }, prefs: BridgeConfig, context: { paseo: PluginHookContext["paseo"] }) {
    let observations: Observation[] = [];
    try {
      const { epoch, entries } = await fetchTail(context.paseo, agent.id, cursors.get(agent.id) ?? null);
      const result = collectObservations(entries, epoch, cursors.get(agent.id) ?? null, { prompts: true, tools: true });
      cursors.set(agent.id, result.cursor);
      observations = result.observations;
    } catch (error) {
      console.warn(`agentmemory: could not read the timeline of ${agent.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const project = await resolveProject(agent.cwd);
    for (const observation of observations) {
      await post(prefs.url, "/agentmemory/observe", observe(agent.id, project, agent.cwd, observation));
    }
    // the Stop hook ends the session after every turn; the engine reopens it on the next observation
    await post(prefs.url, "/agentmemory/session/end", { sessionId: agent.id });
    scheduleSummary(agent.id, prefs, context);
  }

  const posted = new Map<string, string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function scheduleSummary(agentId: string, prefs: BridgeConfig, context: { paseo: PluginHookContext["paseo"] }, attempt = 0) {
    const delay = SUMMARY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    const timer = setTimeout(async () => {
      timers.delete(timer);
      const listing = (await request(prefs.url, "/agentmemory/sessions?limit=100", { method: "GET" })) as
        | { sessions?: { id?: string }[] }
        | null;
      const session = listing?.sessions?.find((entry) => entry.id === agentId);
      const summary = sessionSummary(session);
      if (summary === null) {
        scheduleSummary(agentId, prefs, context, attempt + 1);
        return;
      }
      if (posted.get(agentId) === summary.createdAt) return;
      try {
        await context.paseo.agents.ref(agentId).timeline.append({
          type: "plugin",
          id: `memory-summary-${summary.createdAt}`,
          kind: "memory-summary",
          version: 1,
          data: summary,
        });
        posted.set(agentId, summary.createdAt);
        console.log(`agentmemory: appended summary row for ${agentId}`);
      } catch (error) {
        console.warn(`agentmemory: could not append summary row: ${error instanceof Error ? error.message : String(error)}`);
      }
    }, delay);
    (timer as { unref?: () => void }).unref?.();
    timers.add(timer);
  }

  return () => {
    cursors.clear();
    queues.clear();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
}

function observe(sessionId: string, project: string, cwd: string, observation: Observation) {
  return { ...observation, sessionId, project, cwd, timestamp: new Date().toISOString() };
}

