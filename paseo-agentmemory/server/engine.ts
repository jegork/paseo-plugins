import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isLoopback } from "../shared/bridge";
import { getEngineStatus, startEngine, watchEngineStatus, type EngineStatus } from "../shared/engine";

export type StartResult = { ok: true } | { ok: false; reason: string };

// the first start can download the pinned iii engine, which takes a while
const START_TIMEOUT_MS = 180_000;
// after a failed start, wait before trying again so a broken install does not spawn every minute
const COOLDOWN_MS = 300_000;

type Options = {
  url: string;
  /** true when anything answers HTTP at the url, a 401 included */
  probe: () => Promise<boolean>;
  start: () => Promise<StartResult>;
  now?: () => number;
  /** appended to the reason when a start does not come up, like where its output went */
  startLog?: string;
};

/** Keeps a local agentmemory engine running: starts it when nothing answers, and reports the status. */
export function createEngineKeeper({ url, probe, start, now = Date.now, startLog }: Options) {
  const local = isLoopback(url);
  const listeners = new Set<(status: EngineStatus) => void>();
  let status: EngineStatus = { state: "checking", since: now() };
  let startedAt: number | null = null;
  let failedAt: number | null = null;
  let inflight: Promise<EngineStatus> | null = null;

  function set(next: Omit<EngineStatus, "since">): EngineStatus {
    if (next.state === status.state && next.reason === status.reason) return status;
    status = { ...next, since: now() };
    for (const listener of listeners) listener(status);
    return status;
  }

  async function run(force: boolean): Promise<EngineStatus> {
    if (!local) return set({ state: "down", reason: `The engine at ${url} is remote; start it on that machine.` });
    if (await probe()) {
      startedAt = null;
      failedAt = null;
      return set({ state: "up" });
    }
    const t = now();
    if (startedAt !== null) {
      if (t - startedAt < START_TIMEOUT_MS) return set({ state: "starting" });
      startedAt = null;
      failedAt = t;
      set({ state: "down", reason: `agentmemory did not answer within ${START_TIMEOUT_MS / 60_000} minutes of starting.${startLog ? ` Its output is in ${startLog}.` : ""}` });
    }
    if (!force && failedAt !== null && t - failedAt < COOLDOWN_MS) return status;
    let result: StartResult;
    try {
      result = await start();
    } catch (error) {
      result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) {
      failedAt = t;
      return set({ state: "down", reason: result.reason });
    }
    startedAt = t;
    return set({ state: "starting" });
  }

  function once(force: boolean): Promise<EngineStatus> {
    inflight ??= run(force).finally(() => (inflight = null));
    return inflight;
  }

  return {
    check: () => once(false),
    async startNow(): Promise<EngineStatus> {
      if (inflight) await inflight;
      return once(true);
    },
    status: () => status,
    subscribe(listener: (status: EngineStatus) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const PROBE_TIMEOUT_MS = 2_000;

/** True when anything answers HTTP at the url; auth is the bridge's problem, not liveness. */
export function probeEngine(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const target = new URL("/agentmemory/health", url);
    const req = request({ hostname: target.hostname.replace(/^\[|\]$/g, ""), port: target.port, path: target.pathname, method: "GET" }, (res) => {
      res.resume();
      resolve(true);
    });
    req.setTimeout(PROBE_TIMEOUT_MS, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(false));
    req.end();
  });
}

/**
 * Starts a command that outlives the plugin: its own process group, output appended to `logPath`,
 * so a plugin reload or a closed pipe never takes the engine down with it.
 */
export function spawnDetached(command: string, args: string[], logPath: string, cwd?: string): Promise<StartResult> {
  mkdirSync(dirname(logPath), { recursive: true });
  const log = openSync(logPath, "a");
  return new Promise<StartResult>((resolve) => {
    const child = spawn(command, args, { cwd, detached: true, stdio: ["ignore", log, log], env: process.env });
    child.once("error", (error: NodeJS.ErrnoException) => {
      resolve({ ok: false, reason: error.code === "ENOENT" ? `${command} is not on the Paseo daemon's PATH.` : error.message });
    });
    child.once("spawn", () => {
      child.unref();
      resolve({ ok: true });
    });
  }).finally(() => closeSync(log));
}

const CHECK_EVERY_MS = 60_000;

/** Runs the local engine from Paseo: checked at start and every minute, started when nothing answers. */
export function keepEngine(server: PluginServerContext, url: string): () => void {
  const startLog = join(homedir(), ".agentmemory", "paseo-start.log");
  const keeper = createEngineKeeper({
    url,
    probe: () => probeEngine(url),
    start: () => spawnDetached("agentmemory", [], startLog, homedir()),
    startLog,
  });
  keeper.subscribe((status) => console.log(`agentmemory engine ${status.state}${status.reason ? `: ${status.reason}` : ""}`));
  server.handle(getEngineStatus, () => keeper.status());
  server.handle(startEngine, () => keeper.startNow());
  server.handle(watchEngineStatus, (_input, { push, signal }) => {
    push(keeper.status()).catch(() => undefined);
    const stop = keeper.subscribe((status) => {
      push(status).catch(() => undefined);
    });
    signal.addEventListener("abort", stop, { once: true });
  });
  void keeper.check();
  const timer = setInterval(() => void keeper.check(), CHECK_EVERY_MS);
  return () => clearInterval(timer);
}
