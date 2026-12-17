import { execFile } from "node:child_process";
import { appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { engineOf, type ServerEngine, type ServerState } from "../shared/servers";
import { sampleSchema, type Sample, type ServerLoad } from "../shared/timeline";
import { readSplashStatus } from "./splash";

export const SAMPLE_EVERY_MS = 5_000;
export const KEEP_MS = 24 * 3_600_000;
const RECENT_MS = 15 * 60_000;
const TIMELINE_BUCKETS = 360;
const TOP_PROCESSES = 5;
const BUSY_PCT = 90;
const BUSY_FOR_MS = 60_000;
// a longer pause between samples means sampling stopped, so a busy stretch does not carry over it
const MAX_SAMPLE_GAP_MS = 15_000;
const HOUR_FILE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})\.jsonl$/;

export type GpuClients = Map<number, { name: string; ns: number }>;
export type GpuShare = { name: string; pct: number };
export type MetricsLoad = { running: number; waiting: number; memMb?: number };
export type MemorySample = NonNullable<Sample["mem"]>;
export type CpuTimes = { user: number; nice: number; sys: number; idle: number; irq: number };

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Running GPU time per process, from `ioreg -r -c AGXDeviceUserClient -l -w0`. */
export function parseGpuClients(text: string): GpuClients {
  const clients: GpuClients = new Map();
  for (const block of text.split("+-o ")) {
    const creator = /"IOUserClientCreator" = "pid (\d+), ([^"]*)"/.exec(block);
    if (!creator) continue;
    const pid = Number(creator[1]);
    const ns = [...block.matchAll(/"accumulatedGPUTime"=(\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
    const existing = clients.get(pid);
    clients.set(pid, { name: creator[2]!.trim(), ns: (existing?.ns ?? 0) + ns });
  }
  return clients;
}

export function parseDeviceUtilization(text: string): number | undefined {
  const match = /"Device Utilization %"=(\d+)/.exec(text);
  return match ? Number(match[1]) : undefined;
}

/** Each process's share of the GPU's time between two readings of its running total. */
export function gpuShares(prev: GpuClients | undefined, cur: GpuClients, elapsedMs: number): Map<number, GpuShare> {
  const shares = new Map<number, GpuShare>();
  if (!prev || elapsedMs <= 0) return shares;
  for (const [pid, { name, ns }] of cur) {
    const delta = Math.max(0, ns - (prev.get(pid)?.ns ?? 0));
    shares.set(pid, { name, pct: round1(Math.min(100, (delta / (elapsedMs * 1e6)) * 100)) });
  }
  return shares;
}

/** The heaviest GPU users by name, so a browser's many helper processes count as one. */
export function topShares(shares: Map<number, GpuShare>, n = TOP_PROCESSES): GpuShare[] {
  const byName = new Map<string, number>();
  for (const { name, pct } of shares.values()) byName.set(name, (byName.get(name) ?? 0) + pct);
  return [...byName]
    .map(([name, pct]) => ({ name, pct: round1(Math.min(100, pct)) }))
    .filter((share) => share.pct >= 1)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, n);
}

export function parseMetrics(body: unknown): MetricsLoad | undefined {
  const gauges = (body as { gauges?: Record<string, unknown> } | null)?.gauges;
  const running = gauges?.requests_running;
  const waiting = gauges?.requests_waiting;
  if (typeof running !== "number" || typeof waiting !== "number") return undefined;
  return typeof gauges?.memory_mb === "number" ? { running, waiting, memMb: gauges.memory_mb } : { running, waiting };
}

/** Apps' and the kernel's share of all cores' time between two readings of `os.cpus()`. */
export function cpuUsage(prev: readonly CpuTimes[] | undefined, cur: readonly CpuTimes[]): Sample["cpuUse"] {
  if (!prev || prev.length !== cur.length) return undefined;
  let user = 0;
  let system = 0;
  let total = 0;
  cur.forEach((c, i) => {
    const p = prev[i]!;
    const u = c.user + c.nice - p.user - p.nice;
    const s = c.sys + c.irq - p.sys - p.irq;
    user += u;
    system += s;
    total += u + s + c.idle - p.idle;
  });
  if (total <= 0) return undefined;
  return { user: round1((Math.max(0, user) / total) * 100), system: round1((Math.max(0, system) / total) * 100) };
}

const GIB = 1024 ** 3;
const round1Gb = (bytes: number) => Math.round((bytes / GIB) * 10) / 10;

/** Memory as Activity Monitor counts it, from `vm_stat` and `sysctl -n hw.memsize vm.swapusage kern.memorystatus_vm_pressure_level`. */
export function parseMemory(vmStat: string, sysctl: string): MemorySample | undefined {
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(vmStat)?.[1]);
  const used = (pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") + pages("Pages occupied by compressor")) * pageSize;
  const [memsize, swapusage, pressure] = sysctl.trim().split("\n");
  const total = Number(memsize);
  const swap = /used = ([\d.]+)([MG])/.exec(swapusage ?? "");
  if (!Number.isFinite(used) || !(total > 0) || !swap || !Number(pressure)) return undefined;
  const swapBytes = Number(swap[1]) * (swap[2] === "G" ? GIB : 1024 ** 2);
  return { used: round1Gb(used), total: round1Gb(total), swap: round1Gb(swapBytes), pressure: Number(pressure) };
}

export function hourFile(t: number): string {
  return `${new Date(t).toISOString().slice(0, 13)}.jsonl`;
}

/** Hour files whose hour ended more than `keepMs` ago. Other files are never touched. */
export function staleFiles(names: readonly string[], now: number, keepMs: number): string[] {
  return names.filter((name) => {
    const m = HOUR_FILE.exec(name);
    return m !== null && Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4])) + 3_600_000 < now - keepMs;
  });
}

export function parseSamples(text: string): Sample[] {
  const samples: Sample[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed = sampleSchema.safeParse(JSON.parse(line));
      if (parsed.success) samples.push(parsed.data);
    } catch {
      // a line cut short by a crash mid-write
    }
  }
  return samples;
}

const maxOf = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.max(a, b));

function mergeServers(into: Record<string, ServerLoad>, from: Record<string, ServerLoad>) {
  for (const [name, load] of Object.entries(from)) {
    const existing = into[name] ?? {};
    into[name] = {
      gpu: maxOf(existing.gpu, load.gpu),
      running: maxOf(existing.running, load.running),
      waiting: maxOf(existing.waiting, load.waiting),
      memMb: maxOf(existing.memMb, load.memMb),
    };
    for (const key of ["gpu", "running", "waiting", "memMb"] as const) if (into[name][key] === undefined) delete into[name][key];
  }
}

/** One point per bucket that has samples, keeping each bucket's maximum: a short spike is what makes a Mac lag. */
export function downsample(samples: readonly Sample[], from: number, to: number, buckets: number): Sample[] {
  const bucketMs = (to - from) / buckets;
  const points = new Map<number, { point: Sample; top: Map<string, number> }>();
  for (const s of samples) {
    if (s.t < from || s.t >= to) continue;
    const index = Math.floor((s.t - from) / bucketMs);
    let entry = points.get(index);
    if (!entry) {
      entry = { point: { t: from + index * bucketMs, gpu: undefined, cpu: 0, top: [], servers: {} }, top: new Map() };
      points.set(index, entry);
    }
    entry.point.gpu = maxOf(entry.point.gpu, s.gpu);
    entry.point.cpu = Math.max(entry.point.cpu, s.cpu);
    const busy = (use: Sample["cpuUse"]) => (use ? use.user + use.system : -1);
    if (busy(s.cpuUse) > busy(entry.point.cpuUse)) entry.point.cpuUse = s.cpuUse;
    if (s.mem) {
      const m = entry.point.mem;
      entry.point.mem = m
        ? { used: Math.max(m.used, s.mem.used), total: s.mem.total, swap: Math.max(m.swap, s.mem.swap), pressure: Math.max(m.pressure, s.mem.pressure) }
        : { ...s.mem };
    }
    for (const { name, pct } of s.top) entry.top.set(name, Math.max(entry.top.get(name) ?? 0, pct));
    mergeServers(entry.point.servers, s.servers);
  }
  return [...points.keys()]
    .sort((a, b) => a - b)
    .map((index) => {
      const { point, top } = points.get(index)!;
      point.top = [...top]
        .map(([name, pct]) => ({ name, pct }))
        .sort((a, b) => b.pct - a.pct)
        .slice(0, TOP_PROCESSES);
      if (point.gpu === undefined) delete point.gpu;
      return point;
    });
}

/** When the GPU has stayed at 90% or more for at least a minute up to now, the time that stretch began. */
export function gpuBusySince(samples: readonly Sample[], now: number): number | undefined {
  const last = samples.at(-1);
  if (!last || now - last.t > MAX_SAMPLE_GAP_MS) return undefined;
  let since: number | undefined;
  let next = now;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]!;
    if ((s.gpu ?? 0) < BUSY_PCT || next - s.t > MAX_SAMPLE_GAP_MS) break;
    since = s.t;
    next = s.t;
  }
  return since !== undefined && last.t - since >= BUSY_FOR_MS ? since : undefined;
}

/** Parses `ps -axo pid=,ppid=` into a map of parent pid -> direct child pids. */
export function parseChildPids(psOutput: string): Map<number, number[]> {
  const byParent = new Map<number, number[]>();
  for (const line of psOutput.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const list = byParent.get(ppid);
    if (list) list.push(pid);
    else byParent.set(ppid, [pid]);
  }
  return byParent;
}

/** GPU share for a server process plus its direct children (e.g. Splash's native Metal worker). */
export function serverGpuPct(pid: number | undefined, shares: Map<number, GpuShare>, childrenByParent?: Map<number, number[]>): number | undefined {
  if (pid === undefined) return undefined;
  const pids = [pid, ...(childrenByParent?.get(pid) ?? [])];
  let sum = 0;
  let found = false;
  for (const candidate of pids) {
    const share = shares.get(candidate);
    if (share) {
      sum += share.pct;
      found = true;
    }
  }
  return found ? round1(Math.min(100, sum)) : undefined;
}

/** Servers whose process exists: a just-started one reports "starting" until the next minute's check. */
export function serversToSample(list: readonly { name: string; port: number; state: ServerState; pid?: number; engine?: ServerEngine }[]) {
  return list
    .filter(({ state }) => state === "running" || state === "starting")
    .map(({ name, port, pid, engine }) => (engine ? { name, port, pid, engine } : { name, port, pid }));
}

export type SamplerDeps = {
  dir: string;
  now?: () => number;
  loadavg: () => number;
  cpuTimes: () => CpuTimes[];
  readGpu: () => Promise<{ clients: string; device: string }>;
  servers: () => { name: string; port: number; pid?: number; engine?: ServerEngine }[];
  readMetrics: (port: number, engine?: ServerEngine) => Promise<MetricsLoad | undefined>;
  readMemory: () => Promise<{ vmStat: string; sysctl: string }>;
  readProcessTree?: () => Promise<string>;
};

export function createSampler(deps: SamplerDeps) {
  const now = deps.now ?? Date.now;
  let prev: { t: number; clients: GpuClients; cpu: CpuTimes[] } | undefined;
  let recent: Sample[] = [];
  let busy = false;
  let prunedHour: string | undefined;

  async function prune(t: number) {
    const hour = hourFile(t);
    if (hour === prunedHour) return;
    prunedHour = hour;
    const stale = staleFiles(await readdir(deps.dir), t, KEEP_MS);
    await Promise.all(stale.map((name) => rm(join(deps.dir, name), { force: true })));
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const servers = deps.servers();
      const [gpu, memory, processTree, metrics] = await Promise.all([
        deps.readGpu(),
        deps.readMemory(),
        deps.readProcessTree ? deps.readProcessTree() : Promise.resolve(""),
        Promise.all(servers.map((server) => deps.readMetrics(server.port, server.engine))),
      ]);
      const t = now();
      const clients = parseGpuClients(gpu.clients);
      const shares = gpuShares(prev?.clients, clients, prev ? t - prev.t : 0);
      const childrenByParent = processTree ? parseChildPids(processTree) : undefined;
      const cpu = deps.cpuTimes();
      const cpuUse = cpuUsage(prev?.cpu, cpu);
      prev = { t, clients, cpu };
      const sample: Sample = {
        t,
        gpu: parseDeviceUtilization(gpu.device),
        cpu: round1(deps.loadavg()),
        top: topShares(shares),
        servers: Object.fromEntries(
          servers.map((server, i) => {
            const load: ServerLoad = { ...metrics[i] };
            const pct = serverGpuPct(server.pid, shares, childrenByParent);
            if (pct !== undefined) load.gpu = pct;
            return [server.name, load];
          }),
        ),
      };
      if (sample.gpu === undefined) delete sample.gpu;
      const mem = parseMemory(memory.vmStat, memory.sysctl);
      if (mem) sample.mem = mem;
      if (cpuUse) sample.cpuUse = cpuUse;
      recent = [...recent.filter((s) => s.t > t - RECENT_MS), sample];
      await mkdir(deps.dir, { recursive: true });
      await appendFile(join(deps.dir, hourFile(t)), `${JSON.stringify(sample)}\n`);
      await prune(t);
    } catch (error) {
      console.warn(`mlx-serve load sample failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  }

  return { tick, recent: () => recent };
}

export async function loadTimeline(dir: string, hours: number, now: number) {
  const to = now;
  const from = now - hours * 3_600_000;
  const names = new Set<string>();
  for (let t = from; t < to + 3_600_000; t += 3_600_000) names.add(hourFile(Math.min(t, to)));
  const texts = await Promise.all([...names].map((name) => readFile(join(dir, name), "utf8").catch(() => "")));
  const samples = texts.flatMap(parseSamples).sort((a, b) => a.t - b.t);
  return { from, bucketMs: (to - from) / TIMELINE_BUCKETS, buckets: TIMELINE_BUCKETS, points: downsample(samples, from, to, TIMELINE_BUCKETS) };
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 3_000, maxBuffer: 8 * 1024 * 1024 }, (_error, stdout) => resolve(String(stdout ?? "")));
  });
}

/** GPU time per process and the whole-GPU load; both empty on a Mac without an Apple GPU. */
export async function readGpu(): Promise<{ clients: string; device: string }> {
  const [clients, device] = await Promise.all([
    run("/usr/sbin/ioreg", ["-r", "-c", "AGXDeviceUserClient", "-l", "-w0"]),
    run("/usr/sbin/ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"]),
  ]);
  return { clients, device };
}

export async function readMemory(): Promise<{ vmStat: string; sysctl: string }> {
  const [vmStat, sysctl] = await Promise.all([
    run("/usr/bin/vm_stat", []),
    run("/usr/sbin/sysctl", ["-n", "hw.memsize", "vm.swapusage", "kern.memorystatus_vm_pressure_level"]),
  ]);
  return { vmStat, sysctl };
}

export function readProcessTree(): Promise<string> {
  return run("/bin/ps", ["-axo", "pid=,ppid="]);
}

/** Queue gauges from /metrics.json (mlx-serve) or /status (splash); undefined when unavailable. */
export async function readMetrics(port: number, engine?: ServerEngine): Promise<MetricsLoad | undefined> {
  if (engineOf({ engine }) === "splash") {
    const status = await readSplashStatus(port);
    if (!status) return undefined;
    return {
      running: status.running ?? 0,
      waiting: status.waiting ?? 0,
      ...(status.memoryBytes !== undefined ? { memMb: Math.round(status.memoryBytes / (1024 * 1024)) } : {}),
    };
  }
  return new Promise((resolve) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/metrics.json", method: "GET" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => {
        try {
          resolve(res.statusCode === 200 ? parseMetrics(JSON.parse(body)) : undefined);
        } catch {
          resolve(undefined);
        }
      });
    });
    req.setTimeout(1_000, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(undefined));
    req.end();
  });
}
