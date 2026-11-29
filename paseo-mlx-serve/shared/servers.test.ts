import { describe, expect, test } from "vitest";
import { DEFAULT_SERVERS, mlxSettingsSchema, serverSchema } from "./servers";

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
});
