import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, test } from "vitest";
import { buildServeArgs, inspectPort, isMlxServeOn, parseList, parsePullProgress, pullRefError, tailFile } from "./mlx";

const clef = { name: "clef", model: "mlx-community/clef-flash-4bit", port: 11235, keepRunning: true };

describe("buildServeArgs", () => {
  test("always binds 127.0.0.1, never mlx-serve's 0.0.0.0 default", () => {
    const args = buildServeArgs(clef, "/models");
    expect(args).toEqual(["--model", "/models/mlx-community/clef-flash-4bit", "--serve", "--host", "127.0.0.1", "--port", "11235", "--metrics"]);
    expect(args.join(" ")).not.toContain("0.0.0.0");
  });

  test("passes the context size only when set", () => {
    expect(buildServeArgs({ ...clef, ctxSize: 8192 }, "/models").slice(-2)).toEqual(["--ctx-size", "8192"]);
  });

  test("passes kv-quant, prefix cache budgets, and prefill chunk only when set", () => {
    const args = buildServeArgs(
      {
        ...clef,
        ctxSize: 131072,
        kvQuant: "8",
        prefixCacheMem: "8GB",
        prefixCacheDisk: "20GB",
        prefillChunk: 2048,
      },
      "/models",
    );
    expect(args).toEqual([
      "--model",
      "/models/mlx-community/clef-flash-4bit",
      "--serve",
      "--host",
      "127.0.0.1",
      "--port",
      "11235",
      "--metrics",
      "--ctx-size",
      "131072",
      "--kv-quant",
      "8",
      "--prefix-cache-mem",
      "8GB",
      "--prefix-cache-disk",
      "20GB",
      "--prefill-chunk",
      "2048",
    ]);
  });
});

describe("isMlxServeOn", () => {
  const terminal = "mlx-serve --model /Users/j/.mlx-serve/models/mlx-community/clef-flash-4bit --serve --host 127.0.0.1 --port 11235";

  test("matches the server started by hand in a terminal", () => {
    expect(isMlxServeOn(terminal, 11235)).toBe(true);
    expect(isMlxServeOn(`/opt/homebrew/bin/${terminal}`, 11235)).toBe(true);
    expect(isMlxServeOn(terminal.replace("--port 11235", "--port=11235"), 11235)).toBe(true);
  });

  test("an mlx-serve on another port is not this server", () => {
    expect(isMlxServeOn(terminal, 11236)).toBe(false);
  });

  test("no --port means mlx-serve's default 11234", () => {
    expect(isMlxServeOn("mlx-serve serve", 11234)).toBe(true);
    expect(isMlxServeOn("mlx-serve serve", 11235)).toBe(false);
  });

  test("a different program that only mentions mlx-serve does not match", () => {
    expect(isMlxServeOn("python -m http.server --port 11235 mlx-serve", 11235)).toBe(false);
    expect(isMlxServeOn("node /tmp/mlx-serve-proxy.js --port 11235", 11235)).toBe(false);
    expect(isMlxServeOn("", 11235)).toBe(false);
  });
});

describe("parseList", () => {
  test("reads the table and skips the [mem] banner", () => {
    const out = [
      "[mem] MLX buffer-pool cap 8192 MB (was 124518 MB)",
      "NAME                                                     TYPE               SIZE",
      "mlx-community/clef-flash-4bit                            decision         5.7 GB",
      "ddalcu/Inkling-2-Mini-MLX-8bit                           chat            17.4 GB",
      "",
    ].join("\n");
    expect(parseList(out)).toEqual([
      { name: "mlx-community/clef-flash-4bit", type: "decision", size: "5.7 GB" },
      { name: "ddalcu/Inkling-2-Mini-MLX-8bit", type: "chat", size: "17.4 GB" },
    ]);
  });

  test("an empty store is an empty list", () => {
    expect(parseList("[mem] cap\nNAME   TYPE   SIZE\n")).toEqual([]);
    expect(parseList("")).toEqual([]);
  });
});

describe("pullRefError", () => {
  test.each(["gemma4", "gemma4:26b", "qwen3.6:27b", "mlx-community/gemma-4-e4b-it-4bit", "ddalcu/Qwen3.8-Flash-Next-MLX-Serve-iQ-MLX-4.7bpw"])("accepts %s", (ref) => {
    expect(pullRefError(ref)).toBeNull();
  });

  test.each(["", "--help", "-x", "a/b/c", "a b", "../x", "x;rm -rf ~", "org/.."])("refuses %j", (ref) => {
    expect(pullRefError(ref)).not.toBeNull();
  });
});

describe("parsePullProgress", () => {
  test("takes the last percent on the last line", () => {
    expect(parsePullProgress("fetching config\rmodel.safetensors 12.5%\rmodel.safetensors 40%")).toEqual({ line: "model.safetensors 40%", percent: 40 });
  });

  test("a line without a percent keeps the line only", () => {
    expect(parsePullProgress("done\n")).toEqual({ line: "done" });
  });

  test("drops the [mem] banner", () => {
    expect(parsePullProgress("[mem] MLX buffer-pool cap 8192 MB\n")).toEqual({ line: "" });
  });
});

describe("tailFile", () => {
  test("returns the last lines, and nothing for a missing file", async () => {
    const dir = mkdtempSync(`${tmpdir()}/mlx-`);
    writeFileSync(`${dir}/a.log`, Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n") + "\n");
    expect(await tailFile(`${dir}/a.log`, 3)).toEqual(["line 7", "line 8", "line 9"]);
    expect(await tailFile(`${dir}/missing.log`, 3)).toEqual([]);
  });
});

describe("inspectPort", () => {
  test("a free port is free", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await inspectPort(port)).toEqual({ kind: "free" });
  });

  test("a port this test process holds is another program, named with its pid", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const owner = await inspectPort(port);
      expect(owner).toMatchObject({ kind: "other", pid: process.pid });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
