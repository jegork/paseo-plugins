import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { buildSplashArgs, formatSplashDiskBudget, isSplashOn, parseSplashStatus, probeSplashReady, readSplashStatus } from "./splash";

const qwen4 = {
  name: "qwen4",
  engine: "splash" as const,
  model: "mlx-community/Qwen4-35B-A3B-oQ6e-mtp",
  port: 11237,
  ctxSize: 131072,
  kvQuant: "8" as const,
  prefixCacheDisk: "20GB",
  keepRunning: true,
};

describe("formatSplashDiskBudget", () => {
  test("converts servers.json byte budgets to Splash suffixes", () => {
    expect(formatSplashDiskBudget("20GB")).toBe("20G");
    expect(formatSplashDiskBudget("512MB")).toBe("512M");
    expect(formatSplashDiskBudget("64KB")).toBe("64K");
    expect(formatSplashDiskBudget("off")).toBe("0");
    expect(formatSplashDiskBudget("0")).toBe("0");
  });
});

describe("buildSplashArgs", () => {
  test("reuses local model dir when present, announces repo name, binds 127.0.0.1, and maps tuning flags", () => {
    expect(buildSplashArgs(qwen4, "/models", true)).toEqual([
      "serve",
      "--model",
      "mlx-community/Qwen4-35B-A3B-oQ6e-mtp",
      "--model-dir",
      "/models/mlx-community/Qwen4-35B-A3B-oQ6e-mtp",
      "--served-model-name",
      "Qwen4-35B-A3B-oQ6e-mtp",
      "--announce-served-name",
      "--host",
      "127.0.0.1",
      "--port",
      "11237",
      "--no-webui",
      "--max-context",
      "131072",
      "--kv-format",
      "int8",
      "--max-cache-disk",
      "20G",
      "--persistent-cache",
      "--idle-release",
      "off",
    ]);
  });

  test("omits --model-dir when local weights are absent and maps off/4 kvQuant and disabled disk cache", () => {
    expect(
      buildSplashArgs(
        {
          ...qwen4,
          ctxSize: undefined,
          kvQuant: "4",
          prefixCacheDisk: "off",
          keepRunning: false,
        },
        "/models",
        false,
      ),
    ).toEqual([
      "serve",
      "--model",
      "mlx-community/Qwen4-35B-A3B-oQ6e-mtp",
      "--served-model-name",
      "Qwen4-35B-A3B-oQ6e-mtp",
      "--announce-served-name",
      "--host",
      "127.0.0.1",
      "--port",
      "11237",
      "--no-webui",
      "--kv-format",
      "nvfp4",
      "--max-cache-disk",
      "0",
    ]);
    expect(buildSplashArgs({ ...qwen4, kvQuant: "off", prefixCacheDisk: undefined, ctxSize: undefined, keepRunning: false }, "/models", false)).toContain("bf16");
  });
});

describe("isSplashOn", () => {
  const execd =
    "/opt/homebrew/Cellar/splash/1.8.2/libexec/python/bin/python3 -u -P -m server.server /tmp/model --model mlx-community/Qwen4-35B-A3B-oQ6e-mtp --binary /opt/homebrew/Cellar/splash/1.8.2/libexec/engine/splash --port 11237 --no-webui";
  const launcher = "/opt/homebrew/bin/splash serve --model mlx-community/Qwen4-35B-A3B-oQ6e-mtp --port 11237";

  test("matches both the splash CLI launcher and its exec'd python server.server process", () => {
    expect(isSplashOn(execd, 11237)).toBe(true);
    expect(isSplashOn(execd.replace("--port 11237", "--port=11237"), 11237)).toBe(true);
    expect(isSplashOn(launcher, 11237)).toBe(true);
    expect(isSplashOn(execd, 11238)).toBe(false);
  });

  test("defaults to port 8000 when --port is omitted", () => {
    expect(isSplashOn("splash serve --model unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M", 8000)).toBe(true);
    expect(isSplashOn("splash serve --model unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M", 11237)).toBe(false);
  });

  test("rejects unrelated python or non-splash commands", () => {
    expect(isSplashOn("python3 -m http.server --port 11237", 11237)).toBe(false);
    expect(isSplashOn("python3 -m server.server --binary /usr/bin/other --port 11237", 11237)).toBe(false);
    expect(isSplashOn("mlx-serve --serve --port 11237", 11237)).toBe(false);
    expect(isSplashOn("", 11237)).toBe(false);
  });
});

describe("parseSplashStatus", () => {
  test("extracts readiness, live Metal memory, and request queue counts", () => {
    expect(
      parseSplashStatus({
        ready: true,
        memory_actual: { current_bytes: 32452001792, allocated_bytes: 32445760512 },
        http: { requests: { active: 2 } },
        admission: { waiting: 1 },
      }),
    ).toEqual({
      ready: true,
      memoryBytes: 32452001792,
      running: 2,
      waiting: 1,
    });
  });

  test("returns undefined for non-splash bodies", () => {
    expect(parseSplashStatus(null)).toBeUndefined();
    expect(parseSplashStatus({ gauges: {} })).toBeUndefined();
  });
});

describe("probeSplashReady and readSplashStatus", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  async function serve(handler: (url: string) => { status: number; body: string }): Promise<number> {
    const server = createServer((req, res) => {
      const reply = handler(req.url ?? "/");
      res.statusCode = reply.status;
      res.end(reply.body);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as { port: number }).port;
  }

  test("/ready 200 is ready, 503 while warming up is not ready", async () => {
    const readyPort = await serve((url) => (url === "/ready" ? { status: 200, body: "ok" } : { status: 404, body: "" }));
    const warmingPort = await serve((url) => (url === "/ready" ? { status: 503, body: "loading" } : { status: 404, body: "" }));
    expect(await probeSplashReady(readyPort)).toBe(true);
    expect(await probeSplashReady(warmingPort)).toBe(false);
  });

  test("reads live Splash /status JSON", async () => {
    const port = await serve((url) =>
      url === "/status"
        ? { status: 200, body: JSON.stringify({ ready: true, memory_actual: { current_bytes: 1024 * 1024 * 500 }, http: { requests: { active: 1 } }, admission: { waiting: 0 } }) }
        : { status: 404, body: "" },
    );
    expect(await readSplashStatus(port)).toEqual({ ready: true, memoryBytes: 1024 * 1024 * 500, running: 1, waiting: 0 });
  });
});
