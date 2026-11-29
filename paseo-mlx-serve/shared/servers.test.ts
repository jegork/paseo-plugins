import { describe, expect, test } from "vitest";
import { DEFAULT_SERVERS, keepStopped, mlxSettingsSchema, serverCards, serverSchema, statusFile } from "./servers";

const clef = { name: "clef", model: "mlx-community/clef-flash-4bit", port: 11235, keepRunning: true };

describe("mlxSettingsSchema", () => {
  test("seeds the clef server on 11235 with keep running on when nothing is stored", () => {
    expect(mlxSettingsSchema.parse({})).toEqual({ servers: DEFAULT_SERVERS });
    expect(DEFAULT_SERVERS).toEqual([clef]);
  });

  test("keeps an empty list once the user removed every server", () => {
    expect(mlxSettingsSchema.parse({ servers: [] })).toEqual({ servers: [] });
  });

  test("rejects two servers on one port", () => {
    const result = mlxSettingsSchema.safeParse({ servers: [clef, { ...clef, name: "other" }] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/11235/);
  });

  test("rejects two servers with one name", () => {
    expect(mlxSettingsSchema.safeParse({ servers: [clef, { ...clef, port: 11236 }] }).success).toBe(false);
  });
});

describe("serverSchema", () => {
  test("keepRunning defaults to off and the context size is optional", () => {
    expect(serverSchema.parse({ name: "a", model: "org/m", port: 2000 })).toEqual({ name: "a", model: "org/m", port: 2000, keepRunning: false });
    expect(serverSchema.parse({ name: "a", model: "org/m", port: 2000, ctxSize: 8192 }).ctxSize).toBe(8192);
  });

  test.each([0, 80, 1023, 65536, 1.5, -1])("refuses port %s", (port) => {
    expect(serverSchema.safeParse({ ...clef, port }).success).toBe(false);
  });

  test("accepts the edges 1024 and 65535", () => {
    expect(serverSchema.safeParse({ ...clef, port: 1024 }).success).toBe(true);
    expect(serverSchema.safeParse({ ...clef, port: 65535 }).success).toBe(true);
  });

  test.each(["../etc/passwd", "/abs/path", "org/../x", "org/name/extra", "noslash", "-flag/x", "org/-x", "org /x", ""])("refuses model %j", (model) => {
    expect(serverSchema.safeParse({ ...clef, model }).success).toBe(false);
  });

  test("accepts the real model names", () => {
    for (const model of ["ddalcu/Inkling-2-Mini-MLX-8bit", "ddalcu/Qwen3.8-Flash-Next-MLX-Serve-iQ-MLX-4.7bpw"]) {
      expect(serverSchema.safeParse({ ...clef, model }).success).toBe(true);
    }
  });

  test.each(["", "Clef", "has space", "-x", "a".repeat(41)])("refuses name %j", (name) => {
    expect(serverSchema.safeParse({ ...clef, name }).success).toBe(false);
  });

  test.each([0, -4, 100.5])("refuses context size %s", (ctxSize) => {
    expect(serverSchema.safeParse({ ...clef, ctxSize }).success).toBe(false);
  });

  test("accepts valid tuning options", () => {
    expect(
      serverSchema.parse({
        ...clef,
        kvQuant: "8",
        prefixCacheMem: "8GB",
        prefixCacheDisk: "20GB",
        prefillChunk: 2048,
      }),
    ).toMatchObject({ kvQuant: "8", prefixCacheMem: "8GB", prefixCacheDisk: "20GB", prefillChunk: 2048 });
    for (const kvQuant of ["off", "4", "8"] as const) {
      expect(serverSchema.safeParse({ ...clef, kvQuant }).success).toBe(true);
    }
    for (const size of ["0", "off", "512KB", "1024MB", "10GB"]) {
      expect(serverSchema.safeParse({ ...clef, prefixCacheMem: size, prefixCacheDisk: size }).success).toBe(true);
    }
  });

  test.each(["2", "16", "on", "", "-x"])("refuses kvQuant %j", (kvQuant) => {
    expect(serverSchema.safeParse({ ...clef, kvQuant }).success).toBe(false);
  });

  test.each(["", "8gb", "8G", "10TB", "0GB", "-1GB", "8 GB", "--flag"])("refuses cache budget %j", (budget) => {
    expect(serverSchema.safeParse({ ...clef, prefixCacheMem: budget }).success).toBe(false);
    expect(serverSchema.safeParse({ ...clef, prefixCacheDisk: budget }).success).toBe(false);
  });

  test.each([0, -1, 1024.5])("refuses prefillChunk %s", (prefillChunk) => {
    expect(serverSchema.safeParse({ ...clef, prefillChunk }).success).toBe(false);
  });
});

describe("keepStopped", () => {
  const inkling = { name: "inkling", model: "ddalcu/Inkling-2-Mini-MLX-8bit", port: 11236, keepRunning: true };

  test("turns keep running off for the stopped server only, so a reload does not start it again", () => {
    expect(keepStopped([clef, inkling], "clef")).toEqual([{ ...clef, keepRunning: false }, inkling]);
  });

  test("changes nothing when keep running is already off or the server is gone", () => {
    expect(keepStopped([{ ...clef, keepRunning: false }], "clef")).toBeNull();
    expect(keepStopped([clef], "missing")).toBeNull();
  });
});

describe("statusFile", () => {
  test("lists each server's local address and state for other tools to read", () => {
    expect(statusFile([{ ...clef, state: "running" }], 1_764_000_000_000)).toEqual({
      version: 1,
      updatedAt: "2025-11-24T16:00:00.000Z",
      servers: [{ name: "clef", model: "mlx-community/clef-flash-4bit", baseUrl: "http://127.0.0.1:11235", state: "running", keepRunning: true }],
    });
  });

  test("an empty list is still a valid file, so readers can tell no servers from no plugin", () => {
    expect(statusFile([], 0).servers).toEqual([]);
  });
});

describe("serverCards", () => {
  const embed = { name: "embed", model: "mlx-community/embeddinggemma-2-8bit", port: 11234, keepRunning: true };
  const running = { ...clef, baseUrl: "http://127.0.0.1:11235", state: "running" as const, adopted: false, pid: 28782, since: 1 };

  test("a server just saved shows at once as checking, before the server side has seen it", () => {
    expect(serverCards([clef, embed], [running], 5)).toEqual([
      running,
      { ...embed, baseUrl: "http://127.0.0.1:11234", state: "checking", adopted: false, since: 5 },
    ]);
  });

  test("a removed server disappears at once even while its status is still reported", () => {
    expect(serverCards([], [running], 5)).toEqual([]);
  });

  test("a status for an older config of the same name is not shown against the new port", () => {
    const moved = { ...clef, port: 11240 };
    expect(serverCards([moved], [running], 5)[0]).toMatchObject({ port: 11240, state: "checking", baseUrl: "http://127.0.0.1:11240" });
  });

  test("the saved config wins for fields the user just changed, like keep running", () => {
    expect(serverCards([{ ...clef, keepRunning: false }], [running], 5)[0]).toMatchObject({ state: "running", keepRunning: false });
  });
});
