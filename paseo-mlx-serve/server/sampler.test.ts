import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { Sample } from "../shared/timeline";
import {
  cpuUsage,
  createSampler,
  downsample,
  gpuBusySince,
  gpuShares,
  hourFile,
  loadTimeline,
  parseChildPids,
  parseDeviceUtilization,
  parseGpuClients,
  parseMetrics,
  parseMemory,
  parseSamples,
  readMetrics,
  serverGpuPct,
  serversToSample,
  staleFiles,
  topShares,
} from "./sampler";

const HOUR = 3_600_000;

// trimmed from `ioreg -r -c AGXDeviceUserClient -l -w0` on an M4 Max
function clientsText(entries: { pid: number; name: string; ns: number[] }[]): string {
  return entries
    .map(
      ({ pid, name, ns }) =>
        `+-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1000${pid}>\n    {\n      "IOUserClientCreator" = "pid ${pid}, ${name}"\n      "AppUsage" = (${ns
          .map((n) => `{"API"="Metal","accumulatedGPUTime"=${n}}`)
          .join(",")})\n    }\n`,
    )
    .join("");
}

const deviceText = (pct: number) =>
  `+-o AGXAcceleratorG16X  <class AGXAcceleratorG16X>\n    {\n      "PerformanceStatistics" = {"In use system memory"=5729763328,"Device Utilization %"=${pct},"Renderer Utilization %"=${pct}}\n    }\n`;

const sample = (t: number, gpu: number | undefined, extra: Partial<Sample> = {}): Sample => ({ t, gpu, cpu: 2, top: [], servers: {}, ...extra });

describe("parseGpuClients", () => {
  test("sums every client and every AppUsage entry of one process", () => {
    const text = clientsText([
      { pid: 439, name: "WindowServer", ns: [100, 50] },
      { pid: 439, name: "WindowServer", ns: [25] },
      { pid: 64956, name: "mlx-serve", ns: [7] },
    ]);
    expect(parseGpuClients(text)).toEqual(
      new Map([
        [439, { name: "WindowServer", ns: 175 }],
        [64956, { name: "mlx-serve", ns: 7 }],
      ]),
    );
  });

  test("trims the padded 16-character names macOS reports, like 'Microsoft Teams '", () => {
    expect(parseGpuClients(clientsText([{ pid: 1, name: "Microsoft Teams ", ns: [1] }])).get(1)?.name).toBe("Microsoft Teams");
  });

  test("skips clients with no creator and reads empty output, as on a Mac without an Apple GPU, as nothing", () => {
    expect(parseGpuClients(`+-o AGXDeviceUserClient\n  {"AppUsage" = ({"accumulatedGPUTime"=5})}\n`).size).toBe(0);
    expect(parseGpuClients("").size).toBe(0);
  });
});

describe("parseDeviceUtilization", () => {
  test("reads the whole-GPU percentage, or nothing when ioreg has none", () => {
    expect(parseDeviceUtilization(deviceText(96))).toBe(96);
    expect(parseDeviceUtilization("")).toBeUndefined();
  });
});

describe("gpuShares", () => {
  const at = (entries: [number, string, number][]) => new Map(entries.map(([pid, name, ns]) => [pid, { name, ns }]));

  test("is empty on the first sample, since a running total alone says nothing about the last 5 s", () => {
    expect(gpuShares(undefined, at([[1, "a", 10e9]]), 5_000).size).toBe(0);
  });

  test("turns the growth of each running total into a share of the interval", () => {
    const shares = gpuShares(at([[1, "mlx-serve", 1e9]]), at([[1, "mlx-serve", 3.9e9]]), 5_000);
    expect(shares.get(1)).toEqual({ name: "mlx-serve", pct: 58 });
  });

  test("counts all of a process that appeared during the interval", () => {
    expect(gpuShares(at([]), at([[7, "new", 1e9]]), 5_000).get(7)?.pct).toBe(20);
  });

  test("reads a total that went down, like a process closing one of its clients, as no use rather than negative", () => {
    expect(gpuShares(at([[1, "a", 9e9]]), at([[1, "a", 2e9]]), 5_000).get(1)?.pct).toBe(0);
  });

  test("caps a share at 100 and returns nothing for a zero-length interval", () => {
    expect(gpuShares(at([[1, "a", 0]]), at([[1, "a", 9e9]]), 5_000).get(1)?.pct).toBe(100);
    expect(gpuShares(at([[1, "a", 0]]), at([[1, "a", 9e9]]), 0).size).toBe(0);
  });
});

describe("topShares", () => {
  test("adds up processes with the same name, like browser helpers, and keeps the top ones above 1%", () => {
    const shares = new Map([
      [1, { name: "Helium Helper", pct: 10 }],
      [2, { name: "Helium Helper", pct: 5 }],
      [3, { name: "mlx-serve", pct: 58 }],
      [4, { name: "idle", pct: 0.4 }],
    ]);
    expect(topShares(shares, 5)).toEqual([
      { name: "mlx-serve", pct: 58 },
      { name: "Helium Helper", pct: 15 },
    ]);
    expect(topShares(shares, 1)).toHaveLength(1);
  });
});

describe("parseMetrics", () => {
  test("reads running and waiting requests from /metrics.json", () => {
    expect(parseMetrics({ gauges: { requests_running: 1, requests_waiting: 3, gpu_utilization_pct: 90 } })).toEqual({ running: 1, waiting: 3 });
  });

  test("adds the server's own memory when mlx-serve reports it", () => {
    expect(parseMetrics({ gauges: { requests_running: 0, requests_waiting: 0, memory_mb: 18520 } })).toEqual({ running: 0, waiting: 0, memMb: 18520 });
  });

  test("returns nothing for a body without those gauges, so a server without --metrics is simply missing them", () => {
    expect(parseMetrics({ error: "metrics off" })).toBeUndefined();
    expect(parseMetrics(null)).toBeUndefined();
    expect(parseMetrics({ gauges: { requests_running: "1" } })).toBeUndefined();
  });
});

describe("hourFile and staleFiles", () => {
  test("names files by UTC hour, so a timezone change never splits or merges an hour", () => {
    expect(hourFile(Date.UTC(2026, 10, 29, 17, 2, 5))).toBe("2026-11-29T17.jsonl");
  });

  test("marks hours that ended more than the kept window ago, and leaves other files alone", () => {
    const now = Date.UTC(2026, 10, 29, 17, 30);
    const names = ["2026-11-28T16.jsonl", "2026-11-28T17.jsonl", "2026-11-29T17.jsonl", "notes.txt", "2026-11-28T16.jsonl.tmp"];
    expect(staleFiles(names, now, 24 * HOUR)).toEqual(["2026-11-28T16.jsonl"]);
  });
});

describe("parseSamples", () => {
  test("skips a half-written last line and lines of the wrong shape instead of failing the whole hour", () => {
    const good = JSON.stringify(sample(1, 50));
    const text = `${good}\n{"t":2,"gpu":"high"}\nnot json\n${good}\n{"t":3,"gp`;
    expect(parseSamples(text)).toHaveLength(2);
  });
});

describe("downsample", () => {
  test("keeps the maximum of each bucket, because a short spike is what causes lag", () => {
    const points = downsample([sample(0, 10), sample(5_000, 96), sample(9_000, 20)], 0, 60_000, 6);
    expect(points).toEqual([expect.objectContaining({ t: 0, gpu: 96 })]);
  });

  test("leaves buckets without samples out, so the chart draws a gap rather than 0%", () => {
    const points = downsample([sample(0, 10), sample(50_000, 30)], 0, 60_000, 6);
    expect(points.map((p) => p.t)).toEqual([0, 50_000]);
  });

  test("drops samples outside the range and merges process and server shares by their maximum", () => {
    const points = downsample(
      [
        sample(-1, 99),
        sample(1_000, 40, { top: [{ name: "mlx-serve", pct: 30 }], servers: { embed: { gpu: 30 } } }),
        sample(2_000, 60, { top: [{ name: "WindowServer", pct: 20 }, { name: "mlx-serve", pct: 10 }], servers: { embed: { gpu: 10, waiting: 2 } } }),
        sample(60_000, 99),
      ],
      0,
      60_000,
      6,
    );
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      gpu: 60,
      top: [
        { name: "mlx-serve", pct: 30 },
        { name: "WindowServer", pct: 20 },
      ],
      servers: { embed: { gpu: 30, waiting: 2 } },
    });
  });

  test("treats a sample with no GPU reading as unknown, not as 0%", () => {
    expect(downsample([sample(0, undefined)], 0, 60_000, 6)[0]?.gpu).toBeUndefined();
    expect(downsample([sample(0, undefined), sample(1_000, 5)], 0, 60_000, 6)[0]?.gpu).toBe(5);
  });
});

describe("gpuBusySince", () => {
  const busy = (from: number, to: number, gpu = 95) => Array.from({ length: (to - from) / 5_000 + 1 }, (_, i) => sample(from + i * 5_000, gpu));

  test("reports when the GPU has stayed at 90% or more for at least a minute", () => {
    expect(gpuBusySince([sample(0, 20), ...busy(5_000, 90_000)], 92_000)).toBe(5_000);
  });

  test("stays quiet for a spike shorter than a minute", () => {
    expect(gpuBusySince([sample(0, 20), ...busy(5_000, 40_000)], 42_000)).toBeUndefined();
  });

  test("starts over after a gap in sampling, like a daemon restart", () => {
    const samples = [...busy(0, 60_000), ...busy(120_000, 150_000)];
    expect(gpuBusySince(samples, 152_000)).toBeUndefined();
  });

  test("ignores a busy stretch that is no longer current", () => {
    expect(gpuBusySince(busy(0, 120_000), 200_000)).toBeUndefined();
  });
});

describe("createSampler", () => {
  function harness(start = Date.UTC(2026, 10, 29, 16, 59, 55)) {
    const dir = mkdtempSync(join(tmpdir(), "mlx-sampler-"));
    let now = start;
    let mlxNs = 0;
    let windowNs = 0;
    let gpuCalls = 0;
    let memory = { vmStat: VM_STAT, sysctl: SYSCTL };
    let cpuTimes = [core(0, 0, 0)];
    // null holds the next gpu read until release() is called
    let release: (() => void) | null | undefined;
    const sampler = createSampler({
      dir,
      now: () => now,
      loadavg: () => 3.5,
      cpuTimes: () => cpuTimes,
      readGpu: async () => {
        gpuCalls++;
        if (release === null) await new Promise<void>((resolve) => (release = resolve));
        return {
          clients: clientsText([
            { pid: 64956, name: "mlx-serve", ns: [mlxNs] },
            { pid: 439, name: "WindowServer", ns: [windowNs] },
          ]),
          device: deviceText(90),
        };
      },
      servers: () => [
        { name: "embed", port: 11234, pid: 64956 },
        { name: "clef", port: 11235, pid: undefined },
      ],
      readMetrics: async (port) => (port === 11235 ? { running: 1, waiting: 4 } : undefined),
      readMemory: async () => memory,
    });
    return {
      dir,
      sampler,
      advance: (ms: number, mlx: number, window: number) => {
        cpuTimes = cpuTimes.map((c) => ({ ...c, user: c.user + 300, sys: c.sys + 200, idle: c.idle + 500 }));
        now += ms;
        mlxNs += mlx;
        windowNs += window;
      },
      gpuCalls: () => gpuCalls,
      setMemory: (next: { vmStat: string; sysctl: string }) => (memory = next),
      hold: () => (release = null),
      release: () => release?.(),
    };
  }

  test("writes one line per tick into the file of its UTC hour, rolling over to a new file at the hour", async () => {
    const h = harness();
    await h.sampler.tick();
    h.advance(5_000, 2.9e9, 1e9);
    await h.sampler.tick();
    expect(readdirSync(h.dir).sort()).toEqual(["2026-11-29T16.jsonl", "2026-11-29T17.jsonl"]);
    const [line] = parseSamples(readFileSync(join(h.dir, "2026-11-29T17.jsonl"), "utf8"));
    expect(line).toMatchObject({
      gpu: 90,
      cpu: 3.5,
      top: [
        { name: "mlx-serve", pct: 58 },
        { name: "WindowServer", pct: 20 },
      ],
      servers: { embed: { gpu: 58 }, clef: { running: 1, waiting: 4 } },
      mem: { used: 118.9, total: 128, swap: 21.5, pressure: 1 },
      cpuUse: { user: 30, system: 20 },
    });
  });

  test("still writes the sample when memory cannot be read, just without memory", async () => {
    const h = harness();
    h.setMemory({ vmStat: "", sysctl: "" });
    await h.sampler.tick();
    const [line] = parseSamples(readFileSync(join(h.dir, "2026-11-29T16.jsonl"), "utf8"));
    expect(line).toBeDefined();
    expect(line?.mem).toBeUndefined();
  });

  test("skips a tick while the previous one is still reading, so slow reads never pile up", async () => {
    const h = harness();
    h.hold();
    const first = h.sampler.tick();
    await h.sampler.tick();
    h.release();
    await first;
    expect(h.gpuCalls()).toBe(1);
  });

  test("deletes hour files that fell out of the 24-hour window when it writes", async () => {
    const h = harness();
    writeFileSync(join(h.dir, "2026-11-27T10.jsonl"), "");
    writeFileSync(join(h.dir, "keep.txt"), "");
    await h.sampler.tick();
    expect(readdirSync(h.dir).sort()).toEqual(["2026-11-29T16.jsonl", "keep.txt"]);
  });

  test("keeps the last 15 minutes in memory for the busy check", async () => {
    const h = harness();
    await h.sampler.tick();
    h.advance(16 * 60_000, 0, 0);
    await h.sampler.tick();
    expect(h.sampler.recent()).toHaveLength(1);
  });
});

describe("loadTimeline", () => {
  test("reads only the hour files the range touches and buckets them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mlx-timeline-"));
    const now = Date.UTC(2026, 10, 29, 17, 30);
    appendFileSync(join(dir, "2026-11-29T17.jsonl"), `${JSON.stringify(sample(now - 60_000, 80))}\n`);
    appendFileSync(join(dir, "2026-11-29T16.jsonl"), `${JSON.stringify(sample(now - 45 * 60_000, 30))}\n`);
    appendFileSync(join(dir, "2026-11-29T10.jsonl"), `${JSON.stringify(sample(now - 7 * HOUR, 99))}\n`);
    const timeline = await loadTimeline(dir, 1, now);
    expect(timeline.from).toBe(now - HOUR);
    expect(timeline.buckets).toBe(360);
    expect(timeline.points.map((p) => p.gpu)).toEqual([30, 80]);
  });

  test("returns an empty timeline when nothing was recorded yet", async () => {
    const timeline = await loadTimeline(join(tmpdir(), "mlx-timeline-missing-dir"), 24, Date.now());
    expect(timeline.points).toEqual([]);
  });
});

describe("readMetrics", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  async function serve(status: number, body: string): Promise<number> {
    const server = createServer((_req, res) => {
      res.statusCode = status;
      res.end(body);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as { port: number }).port;
  }

  test("reads the queue gauges from a real /metrics.json", async () => {
    const port = await serve(200, JSON.stringify({ gauges: { requests_running: 2, requests_waiting: 0 } }));
    expect(await readMetrics(port)).toEqual({ running: 2, waiting: 0 });
  });

  test("reads queue gauges and memory from Splash /status when engine is splash", async () => {
    const port = await serve(
      200,
      JSON.stringify({
        ready: true,
        memory_actual: { current_bytes: 30 * 1024 * 1024 * 1024 },
        http: { requests: { active: 1 } },
        admission: { waiting: 2 },
      }),
    );
    expect(await readMetrics(port, "splash")).toEqual({ running: 1, waiting: 2, memMb: 30720 });
  });

  test("returns nothing for the 503 a server without --metrics answers, or a closed port", async () => {
    expect(await readMetrics(await serve(503, "metrics disabled"))).toBeUndefined();
    const closed = await serve(200, "{}");
    servers.pop()?.close();
    expect(await readMetrics(closed)).toBeUndefined();
  });
});

describe("serversToSample", () => {
  test("includes a server the plugin just started, which stays 'starting' until the next minute's check", () => {
    const list = [
      { name: "embed", port: 11234, state: "starting" as const, pid: 57849 },
      { name: "clef", port: 11235, state: "running" as const, pid: 57848 },
      { name: "old", port: 11236, state: "stopped" as const },
      { name: "broken", port: 11237, state: "failed" as const },
      { name: "new", port: 11238, state: "checking" as const },
    ];
    expect(serversToSample(list)).toEqual([
      { name: "embed", port: 11234, pid: 57849 },
      { name: "clef", port: 11235, pid: 57848 },
    ]);
  });

  test("keeps a running server whose pid is unknown, like one owned by another user, for its metrics", () => {
    expect(serversToSample([{ name: "x", port: 1, state: "running" as const }])).toEqual([{ name: "x", port: 1, pid: undefined }]);
  });
});

// from vm_stat and sysctl on an M4 Max with 128 GB while 22 GB was swapped out
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    12783.
Pages active:                                1849582.
Pages wired down:                            2012921.
Pages purgeable:                               31083.
Anonymous pages:                             3197524.
Pages occupied by compressor:                2615273.
`;
const SYSCTL = `137438953472
total = 23552.00M  used = 22011.94M  free = 1540.06M  (encrypted)
1
`;

describe("parseMemory", () => {
  test("counts used memory the way Activity Monitor does: app memory, wired and compressed", () => {
    // (3197524 - 31083 + 2012921 + 2615273) pages of 16 KiB
    expect(parseMemory(VM_STAT, SYSCTL)).toEqual({ used: 118.9, total: 128, swap: 21.5, pressure: 1 });
  });

  test("reads a swap total in gigabytes and a critical pressure level", () => {
    const sysctl = "137438953472\ntotal = 4096.00M  used = 1.50G  free = 2.50G  (encrypted)\n4\n";
    expect(parseMemory(VM_STAT, sysctl)).toMatchObject({ swap: 1.5, pressure: 4 });
  });

  test("returns nothing when vm_stat or sysctl gave no usable numbers", () => {
    expect(parseMemory("", SYSCTL)).toBeUndefined();
    expect(parseMemory(VM_STAT, "")).toBeUndefined();
  });
});

describe("downsample memory", () => {
  test("keeps each bucket's highest used memory, swap and pressure, and leaves memory out of buckets that had none", () => {
    const points = downsample(
      [
        sample(0, 10, { mem: { used: 100, total: 128, swap: 20, pressure: 1 }, servers: { summarize: { memMb: 18000 } } }),
        sample(1_000, 10, { mem: { used: 120, total: 128, swap: 22, pressure: 2 }, servers: { summarize: { memMb: 18500 } } }),
        sample(50_000, 10),
      ],
      0,
      60_000,
      6,
    );
    expect(points[0]).toMatchObject({ mem: { used: 120, total: 128, swap: 22, pressure: 2 }, servers: { summarize: { memMb: 18500 } } });
    expect(points[1]?.mem).toBeUndefined();
  });
});

function core(user: number, sys: number, idle: number, nice = 0, irq = 0) {
  return { user, nice, sys, idle, irq };
}

describe("cpuUsage", () => {
  test("is empty on the first sample, since running totals alone say nothing about the last 5 s", () => {
    expect(cpuUsage(undefined, [core(100, 50, 850)])).toBeUndefined();
  });

  test("splits the busy time since the last sample into apps (user and nice) and kernel (sys and irq) across all cores", () => {
    const prev = [core(0, 0, 0), core(0, 0, 0)];
    const cur = [core(300, 150, 400, 100, 50), core(0, 0, 1000)];
    expect(cpuUsage(prev, cur)).toEqual({ user: 20, system: 10 });
  });

  test("returns nothing when the core count changed or no time passed, instead of a made-up number", () => {
    expect(cpuUsage([core(0, 0, 0)], [core(1, 1, 1), core(1, 1, 1)])).toBeUndefined();
    expect(cpuUsage([core(5, 5, 5)], [core(5, 5, 5)])).toBeUndefined();
  });
});

describe("parseChildPids and serverGpuPct", () => {
  test("attributes a child Metal worker's GPU share to its parent server pid", () => {
    const children = parseChildPids("  100    1\n  200  100\n  201  100\n  300    1\n");
    const shares = new Map([
      [200, { name: "splash", pct: 64.5 }],
      [300, { name: "WindowServer", pct: 10 }],
    ]);
    expect(serverGpuPct(100, shares, children)).toBe(64.5);
    expect(serverGpuPct(300, shares, children)).toBe(10);
    expect(serverGpuPct(999, shares, children)).toBeUndefined();
  });
});

describe("downsample cpu use", () => {
  test("keeps the busiest sample's split rather than mixing the highest app and kernel shares from different moments", () => {
    const points = downsample(
      [sample(0, 10, { cpuUse: { user: 70, system: 5 } }), sample(1_000, 10, { cpuUse: { user: 20, system: 60 } })],
      0,
      60_000,
      6,
    );
    expect(points[0]?.cpuUse).toEqual({ user: 20, system: 60 });
  });
});
