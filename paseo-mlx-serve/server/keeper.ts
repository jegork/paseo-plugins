import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { request } from "node:http";
import { dirname } from "node:path";
import type { ServerState } from "../shared/servers";

export type StartResult = { ok: true; pid?: number } | { ok: false; reason: string };

/** What answers on a server's port. `ours` is true when this plugin started that process. */
export type Probe =
  | { kind: "up"; pid?: number; ours: boolean }
  // mlx-serve listens but /health does not answer yet, as while it loads a model
  | { kind: "loading"; pid: number; ours: boolean }
  | { kind: "down" }
  | { kind: "blocked"; reason: string };

export type KeeperStatus = { state: ServerState; reason?: string; adopted: boolean; pid?: number; since: number };

// loading a large model from disk takes a while
const START_TIMEOUT_MS = 180_000;
// after a failed start, wait before trying again so a broken model does not spawn every minute
const COOLDOWN_MS = 300_000;

type Options = {
  probe: () => Promise<Probe>;
  start: () => Promise<StartResult>;
  /** read on every check, so a settings change applies without a new keeper */
  keepRunning: () => boolean;
  now?: () => number;
  /** appended to the reason when a start does not come up, like where its output went */
  startLog?: string;
  label?: string;
};

/** Keeps one model server running: adopts whatever server already answers, starts it when nothing does. */
export function createServerKeeper({ probe, start, keepRunning, now = Date.now, startLog, label = "mlx-serve" }: Options) {
  const listeners = new Set<(status: KeeperStatus) => void>();
  let status: KeeperStatus = { state: "checking", adopted: false, since: now() };
  let startedAt: number | null = null;
  let failedAt: number | null = null;
  // set by a stop, so keep running does not undo it
  let held = false;
  let inflight: Promise<KeeperStatus> | null = null;

  function set(next: Omit<KeeperStatus, "since">): KeeperStatus {
    if (next.state === status.state && next.reason === status.reason && next.adopted === status.adopted && next.pid === status.pid) return status;
    status = { ...next, since: now() };
    for (const listener of listeners) listener(status);
    return status;
  }

  async function run(force: boolean): Promise<KeeperStatus> {
    const found = await probe();
    if (found.kind === "blocked") {
      startedAt = null;
      return set({ state: "failed", reason: found.reason, adopted: false });
    }
    if (found.kind === "up") {
      startedAt = null;
      failedAt = null;
      return set({ state: "running", adopted: !found.ours, pid: found.pid });
    }
    if (found.kind === "loading") return set({ state: "starting", adopted: !found.ours, pid: found.pid });
    const t = now();
    if (startedAt !== null) {
      if (t - startedAt < START_TIMEOUT_MS) return set({ state: "starting", adopted: false });
      startedAt = null;
      failedAt = t;
      set({
        state: "failed",
        reason: `${label} did not answer within ${START_TIMEOUT_MS / 60_000} minutes of starting.${startLog ? ` Its output is in ${startLog}.` : ""}`,
        adopted: false,
      });
    }
    if (!force && (held || !keepRunning())) return status.state === "failed" ? status : set({ state: "stopped", adopted: false });
    if (!force && failedAt !== null && t - failedAt < COOLDOWN_MS) return status;
    let result: StartResult;
    try {
      result = await start();
    } catch (error) {
      result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) {
      failedAt = t;
      return set({ state: "failed", reason: result.reason, adopted: false });
    }
    startedAt = t;
    return set({ state: "starting", adopted: false, pid: result.pid });
  }

  function once(force: boolean): Promise<KeeperStatus> {
    inflight ??= run(force).finally(() => (inflight = null));
    return inflight;
  }

  return {
    check: () => once(false),
    /** Starts now, skipping the cooldown and a stop's hold. */
    async start(): Promise<KeeperStatus> {
      held = false;
      if (inflight) await inflight;
      return once(true);
    },
    /** Called after a stop: keep running leaves the server down until it is started again. */
    hold() {
      held = true;
      startedAt = null;
    },
    status: () => status,
    subscribe(listener: (status: KeeperStatus) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type ServerKeeper = ReturnType<typeof createServerKeeper>;

const PROBE_TIMEOUT_MS = 2_000;

/** True when anything answers HTTP on 127.0.0.1:<port>/health, whatever the status. */
export function probeHealth(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/health", method: "GET" }, (res) => {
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
 * so a plugin reload or a daemon restart never takes the server down with it.
 */
export function spawnDetached(command: string, args: string[], logPath: string, env: NodeJS.ProcessEnv = process.env): Promise<StartResult> {
  mkdirSync(dirname(logPath), { recursive: true });
  const log = openSync(logPath, "a");
  return new Promise<StartResult>((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: ["ignore", log, log], env });
    child.once("error", (error: NodeJS.ErrnoException) => {
      resolve({ ok: false, reason: error.code === "ENOENT" ? `${command} is not on the Paseo daemon's PATH.` : error.message });
    });
    child.once("spawn", () => {
      child.unref();
      resolve({ ok: true, pid: child.pid });
    });
  }).finally(() => closeSync(log));
}
