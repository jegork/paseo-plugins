import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus, loadavg } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  engineOf,
  listModels,
  listPulls,
  listServers,
  getServerList,
  saveServerList,
  serverAction,
  serverLog,
  startPull,
  statusFile,
  type Pull,
  type ServerConfig,
  type ServerEngine,
  type ServerStatus,
} from "../shared/servers";
import { readTimeline } from "../shared/timeline";
import { CONFIG_FILE, loadConfig, saveConfig, watchConfig, type ConfigState } from "./config";
import { createSampler, gpuBusySince, loadTimeline, readGpu, readMemory, readMetrics, readProcessTree, SAMPLE_EVERY_MS, serversToSample } from "./sampler";
import { createServerKeeper, probeHealth, spawnDetached, type Probe, type ServerKeeper } from "./keeper";
import {
  buildServeArgs,
  CHILD_PATH,
  MLX_HOME,
  MODELS_DIR,
  inspectPort,
  listDownloaded,
  mlxServeBin,
  parsePullProgress,
  pidPath,
  pullRefError,
  readProps,
  serverLogPath,
  startLogPath,
  tailFile,
  type PortOwner,
} from "./mlx";
import { buildSplashArgs, probeSplashReady, readSplashStatus, splashBin } from "./splash";

const CHECK_EVERY_MS = 60_000;
const STATUS_FILE = join(MLX_HOME, "paseo-servers.json");
const METRICS_DIR = join(MLX_HOME, "paseo-metrics");
const STOP_WAIT_MS = 15_000;

function readPid(port: number): number | null {
  try {
    const pid = Number(readFileSync(pidPath(port), "utf8").trim());
    return Number.isInteger(pid) ? pid : null;
  } catch {
    return null;
  }
}

function blockedReason(port: number, owner: Exclude<PortOwner, { kind: "free" }>, expected: ServerEngine): string {
  return `Port ${port} is used by ${owner.command} (pid ${owner.pid}), not ${expected}. Pick another port or stop that program.`;
}

/** Who answers on the port: the configured engine (ours or adopted), nothing, or another program that blocks it. */
export async function probeServer(port: number, engine: ServerEngine = "mlx-serve"): Promise<Probe> {
  const [owner, healthy] = await Promise.all([inspectPort(port), engine === "splash" ? probeSplashReady(port) : probeHealth(port)]);
  if (owner.kind === "free") return healthy ? { kind: "up", ours: false } : { kind: "down" };
  if (owner.kind !== engine) return { kind: "blocked", reason: blockedReason(port, owner, engine) };
  const ours = readPid(port) === owner.pid;
  return healthy ? { kind: "up", pid: owner.pid, ours } : { kind: "loading", pid: owner.pid, ours };
}

async function startServer(config: ServerConfig) {
  const engine = engineOf(config);
  const env = { ...process.env, PATH: CHILD_PATH };
  let command: string;
  let args: string[];
  switch (engine) {
    case "mlx-serve":
      command = mlxServeBin();
      args = buildServeArgs(config);
      break;
    case "splash":
      command = splashBin();
      args = buildSplashArgs(config, MODELS_DIR);
      break;
    default: {
      const _exhaustive: never = engine;
      return { ok: false as const, reason: `Unsupported engine: ${String(_exhaustive)}` };
    }
  }
  const result = await spawnDetached(command, args, startLogPath(config.port), env);
  if (result.ok && result.pid !== undefined) writeFileSync(pidPath(config.port), String(result.pid));
  return result;
}

async function waitUntilFree(port: number): Promise<boolean> {
  const deadline = Date.now() + STOP_WAIT_MS;
  while (Date.now() < deadline) {
    if ((await inspectPort(port)).kind === "free") return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

type Entry = { config: ServerConfig; keeper: ServerKeeper };

const sameProcess = (a: ServerConfig, b: ServerConfig) =>
  engineOf(a) === engineOf(b) &&
  a.model === b.model &&
  a.port === b.port &&
  a.ctxSize === b.ctxSize &&
  a.kvQuant === b.kvQuant &&
  a.prefixCacheMem === b.prefixCacheMem &&
  a.prefixCacheDisk === b.prefixCacheDisk &&
  a.prefillChunk === b.prefillChunk;

export function createManager(server: PluginServerContext): () => void {
  const entries = new Map<string, Entry>();

  // other plugins cannot call this plugin's rpc, so agent-tree and scripts read the addresses from a file
  function writeStatusFile() {
    const servers = [...entries.values()].map(({ config, keeper }) => ({ ...config, state: keeper.status().state }));
    try {
      const temp = `${STATUS_FILE}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(statusFile(servers, Date.now()), null, 2)}\n`);
      renameSync(temp, STATUS_FILE);
    } catch (error) {
      console.warn(`mlx-serve status file not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function entryFor(config: ServerConfig): Entry {
    const engine = engineOf(config);
    const entry: Entry = {
      config,
      keeper: createServerKeeper({
        probe: () => probeServer(entry.config.port, engineOf(entry.config)),
        start: () => startServer(entry.config),
        keepRunning: () => entry.config.keepRunning,
        startLog: startLogPath(config.port),
        label: engine,
      }),
    };
    entry.keeper.subscribe(() => writeStatusFile());
    entry.keeper.subscribe((status) =>
      console.log(
        `${engine} ${config.name} on ${config.port} ${status.state}${status.adopted ? " (adopted)" : ""}${status.pid ? ` pid ${status.pid}` : ""}${status.reason ? `: ${status.reason}` : ""}`,
      ),
    );
    return entry;
  }

  // a server removed from the list keeps running; the plugin only stops what the user asks it to
  function reconcile(configs: ServerConfig[]) {
    const names = new Set(configs.map((config) => config.name));
    for (const name of entries.keys()) if (!names.has(name)) entries.delete(name);
    for (const config of configs) {
      const existing = entries.get(config.name);
      if (existing && sameProcess(existing.config, config)) existing.config = config;
      else entries.set(config.name, entryFor(config));
    }
    writeStatusFile();
  }

  const checkAll = () => Promise.all([...entries.values()].map((entry) => entry.keeper.check()));

  async function readConfig(): Promise<ConfigState> {
    try {
      return await loadConfig(CONFIG_FILE);
    } catch (error) {
      return { status: "invalid", error: `${CONFIG_FILE} could not be read: ${error instanceof Error ? error.message : String(error)}`, revision: "" };
    }
  }

  async function load() {
    const state = await readConfig();
    if (state.status === "invalid") {
      console.error(`mlx-serve server list is invalid, keeping the last one: ${state.error}`);
      return;
    }
    reconcile(state.servers);
    await checkAll();
  }

  async function status(entry: Entry): Promise<ServerStatus> {
    const { config, keeper } = entry;
    const current = keeper.status();
    const memoryBytes =
      current.state !== "running"
        ? undefined
        : engineOf(config) === "splash"
          ? (await readSplashStatus(config.port))?.memoryBytes
          : (await readProps(config.port)).memoryBytes;
    return {
      ...config,
      baseUrl: `http://127.0.0.1:${config.port}`,
      state: current.state,
      reason: current.reason,
      adopted: current.adopted,
      pid: current.pid,
      memoryBytes,
      since: current.since,
    };
  }

  async function stop(entry: Entry, confirm: boolean) {
    const { port, name } = entry.config;
    const engine = engineOf(entry.config);
    const owner = await inspectPort(port);
    if (owner.kind === "free") {
      entry.keeper.hold();
      await entry.keeper.check();
      return { ok: true, message: `${name} is not running.`, needsConfirm: false };
    }
    if (owner.kind !== engine) return { ok: false, message: blockedReason(port, owner, engine), needsConfirm: false };
    if (readPid(port) !== owner.pid && !confirm) {
      return {
        ok: false,
        needsConfirm: true,
        message: `${name} on port ${port} was started outside Paseo (pid ${owner.pid}: ${owner.command}). Stop it anyway?`,
      };
    }
    entry.keeper.hold();
    try {
      process.kill(owner.pid, "SIGTERM");
    } catch (error) {
      return { ok: false, message: `Could not stop pid ${owner.pid}: ${error instanceof Error ? error.message : String(error)}`, needsConfirm: false };
    }
    const freed = await waitUntilFree(port);
    if (freed) rmSync(pidPath(port), { force: true });
    await entry.keeper.check();
    return freed
      ? { ok: true, message: `Stopped ${name}.`, needsConfirm: false }
      : { ok: false, message: `${name} (pid ${owner.pid}) is still shutting down after ${STOP_WAIT_MS / 1000} seconds.`, needsConfirm: false };
  }

  const sampler = createSampler({
    dir: METRICS_DIR,
    loadavg: () => loadavg()[0] ?? 0,
    cpuTimes: () => cpus().map((cpu) => cpu.times),
    readGpu,
    readMetrics,
    readMemory,
    readProcessTree,
    servers: () => serversToSample([...entries.values()].map(({ config, keeper }) => ({ ...config, ...keeper.status() }))),
  });

  server.handle(listServers, async () => {
    const recent = sampler.recent();
    return {
      servers: await Promise.all([...entries.values()].map(status)),
      load: { gpu: recent.at(-1)?.gpu, busySince: gpuBusySince(recent, Date.now()) },
    };
  });

  server.handle(getServerList, async () => {
    const state = await readConfig();
    return state.status === "ready"
      ? { servers: state.servers, revision: state.revision }
      : { servers: [...entries.values()].map((entry) => entry.config), revision: state.revision, error: state.error };
  });

  server.handle(saveServerList, async ({ servers, revision }) => {
    const result = await saveConfig(CONFIG_FILE, servers, revision);
    if (result.ok) await load();
    return result;
  });

  server.handle(readTimeline, async ({ hours }) => ({ ...(await loadTimeline(METRICS_DIR, hours, Date.now())), cores: availableParallelism() }));

  server.handle(serverAction, async ({ name, action, confirm }) => {
    const entry = entries.get(name);
    if (!entry) return { ok: false, message: `No server is named ${name}.`, needsConfirm: false };
    if (action !== "start") {
      const stopped = await stop(entry, confirm);
      if (action === "stop" || !stopped.ok) return stopped;
    }
    const started = await entry.keeper.start();
    const ok = started.state === "starting" || started.state === "running";
    return { ok, message: ok ? `${name} is ${started.state}.` : (started.reason ?? `${name} did not start.`), needsConfirm: false };
  });

  server.handle(serverLog, async ({ name, lines }) => {
    const entry = entries.get(name);
    if (!entry) throw new Error(`No server is named ${name}.`);
    const port = entry.config.port;
    if (engineOf(entry.config) === "splash") {
      return {
        path: startLogPath(port),
        lines: await tailFile(startLogPath(port), lines),
        startPath: startLogPath(port),
        startLines: [],
      };
    }
    return {
      path: serverLogPath(port),
      lines: await tailFile(serverLogPath(port), lines),
      startPath: startLogPath(port),
      startLines: await tailFile(startLogPath(port), 20),
    };
  });

  server.handle(listModels, () => listDownloaded());

  const pulls = new Map<string, Pull>();
  const pullChildren = new Set<ChildProcess>();

  server.handle(startPull, ({ ref }) => {
    const trimmed = ref.trim();
    const error = pullRefError(trimmed);
    if (error) return { ok: false, message: error };
    if (pulls.get(trimmed)?.state === "running") return { ok: false, message: `${trimmed} is already downloading.` };
    const pull: Pull = { ref: trimmed, state: "running", line: "Starting…", startedAt: Date.now() };
    pulls.set(trimmed, pull);
    const child = spawn(mlxServeBin(), ["pull", trimmed], { env: { ...process.env, PATH: CHILD_PATH }, stdio: ["ignore", "pipe", "pipe"] });
    pullChildren.add(child);
    const onData = (chunk: Buffer) => {
      const progress = parsePullProgress(chunk.toString("utf8"));
      if (progress.line === "") return;
      pull.line = progress.line;
      if (progress.percent !== undefined) pull.percent = progress.percent;
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("error", (err) => {
      pull.state = "failed";
      pull.line = err.message;
    });
    child.once("close", (code) => {
      pullChildren.delete(child);
      if (pull.state !== "running") return;
      pull.state = code === 0 ? "done" : "failed";
      if (code === 0) pull.percent = 100;
      console.log(`mlx-serve pull ${trimmed} ${pull.state}${code ? ` (exit ${code}): ${pull.line}` : ""}`);
    });
    return { ok: true, message: `Downloading ${trimmed}.` };
  });

  server.handle(listPulls, () => ({ pulls: [...pulls.values()].sort((a, b) => b.startedAt - a.startedAt) }));

  const stopWatching = watchConfig(CONFIG_FILE, () => void load());
  void load();
  const timer = setInterval(() => void checkAll(), CHECK_EVERY_MS);
  const sampleTimer = setInterval(() => void sampler.tick(), SAMPLE_EVERY_MS);
  return () => {
    clearInterval(timer);
    clearInterval(sampleTimer);
    stopWatching();
    for (const child of pullChildren) child.kill();
  };
}
