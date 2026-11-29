import { describe, expect, test } from "vitest";
import { busyLabel, mlxShare, type Sample } from "./timeline";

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
