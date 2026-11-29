import { describe, expect, test } from "vitest";
import { busyLabel, cpuBar, memoryBar, mlxShare, type Sample } from "./timeline";

const point = (gpu: number | undefined, servers: Sample["servers"]): Sample => ({ t: 0, gpu, cpu: 0, top: [], servers });

describe("mlxShare", () => {
  test("adds up every server's share of the GPU", () => {
    expect(mlxShare(point(90, { embed: { gpu: 40 }, clef: { gpu: 10 } }))).toBe(50);
  });

  test("never draws more mlx load than the GPU's whole load, since the two are read a moment apart", () => {
    expect(mlxShare(point(30, { embed: { gpu: 45 } }))).toBe(30);
  });

  test("is 0 when the GPU load is unknown or no server reported a share", () => {
    expect(mlxShare(point(undefined, { embed: { gpu: 45 } }))).toBe(0);
    expect(mlxShare(point(80, { clef: { running: 1 } }))).toBe(0);
  });
});

describe("busyLabel", () => {
  test("says how long the GPU has been busy, rounded to whole minutes and never below 1", () => {
    expect(busyLabel({ gpu: 96, busySince: 0 }, 3 * 60_000 + 20_000)).toBe("GPU 96% for 3 min");
    expect(busyLabel({ gpu: 96, busySince: 0 }, 20_000)).toBe("GPU 96% for 1 min");
  });

  test("is null when the GPU is not busy or the load is unknown", () => {
    expect(busyLabel({ gpu: 40 }, 0)).toBeNull();
    expect(busyLabel(undefined, 0)).toBeNull();
    expect(busyLabel({ busySince: 0 }, 0)).toBeNull();
  });
});

describe("cpuBar", () => {
  const at = (cpuUse?: Sample["cpuUse"]): Sample => ({ t: 0, cpu: 30, top: [], servers: {}, cpuUse });

  test("stacks app time and kernel time, with the kernel as the highlighted part", () => {
    expect(cpuBar(at({ user: 42.4, system: 31.2 }))).toEqual({ total: 73.6, part: 31.2, tone: "normal" });
  });

  test("turns amber only when the CPU is really 90% busy, however high the load average is", () => {
    expect(cpuBar(at({ user: 60, system: 30 }))?.tone).toBe("warn");
    expect(cpuBar(at({ user: 20, system: 10 }))?.tone).toBe("normal");
  });

  test("draws nothing for a point recorded before CPU use was sampled, rather than 0%", () => {
    expect(cpuBar(at(undefined))).toBeNull();
  });
});

describe("memoryBar", () => {
  test("splits used memory into the part mlx servers hold and the rest, as percentages of the total", () => {
    const point: Sample = { t: 0, cpu: 0, top: [], servers: { summarize: { memMb: 18 * 1024 }, embed: { memMb: 1024 } }, mem: { used: 64, total: 128, swap: 0, pressure: 1 } };
    expect(memoryBar(point)).toEqual({ total: 50, part: 14.8, tone: "normal" });
  });

  test("never draws more mlx memory than is used, and flags warning and critical pressure", () => {
    const base = { t: 0, cpu: 0, top: [], servers: { x: { memMb: 200 * 1024 } } };
    expect(memoryBar({ ...base, mem: { used: 32, total: 128, swap: 0, pressure: 2 } })).toEqual({ total: 25, part: 25, tone: "warn" });
    expect(memoryBar({ ...base, mem: { used: 32, total: 128, swap: 0, pressure: 4 } }).tone).toBe("critical");
  });

  test("is empty for a point recorded before memory was sampled", () => {
    expect(memoryBar({ t: 0, cpu: 0, top: [], servers: {} })).toEqual({ total: 0, part: 0, tone: "normal" });
  });
});
