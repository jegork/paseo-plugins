import { existsSync } from "node:fs";
import { request } from "node:http";
import { basename, join } from "node:path";
import type { KvQuant, ServerConfig } from "../shared/servers";

const DEFAULT_SPLASH_PORT = 8000;
const REQUEST_TIMEOUT_MS = 2_000;

export function splashBin(): string {
  for (const candidate of ["/opt/homebrew/bin/splash", "/usr/local/bin/splash"]) if (existsSync(candidate)) return candidate;
  return "splash";
}

function splashKvFormat(kvQuant: KvQuant): "bf16" | "nvfp4" | "int8" {
  switch (kvQuant) {
    case "off":
      return "bf16";
    case "4":
      return "nvfp4";
    case "8":
      return "int8";
    default: {
      const _exhaustive: never = kvQuant;
      return _exhaustive;
    }
  }
}

/** Converts servers.json byte budgets (20GB, 512MB, off) to Splash's size format (20G, 512M, 0). */
export function formatSplashDiskBudget(budget: string): string {
  if (budget === "0" || budget === "off") return "0";
  const match = /^([1-9]\d*)(KB|MB|GB)$/.exec(budget);
  if (!match) return budget;
  return `${match[1]}${match[2]![0]}`;
}

export function buildSplashArgs(server: ServerConfig, modelsDir: string, hasLocalModel?: boolean): string[] {
  const localDir = join(modelsDir, server.model);
  const useLocal = hasLocalModel ?? existsSync(localDir);
  const repoName = server.model.split("/")[1];
  const args = ["serve", "--model", server.model];
  if (useLocal) args.push("--model-dir", localDir);
  // announce the bare repo name too so clients configured for mlx-serve (e.g. omp models.yml) keep working unchanged
  if (repoName) args.push("--served-model-name", repoName, "--announce-served-name");
  args.push("--host", "127.0.0.1", "--port", String(server.port), "--no-webui");
  if (server.ctxSize !== undefined) args.push("--max-context", String(server.ctxSize));
  if (server.kvQuant !== undefined) args.push("--kv-format", splashKvFormat(server.kvQuant));
  if (server.prefixCacheDisk !== undefined) {
    const disk = formatSplashDiskBudget(server.prefixCacheDisk);
    args.push("--max-cache-disk", disk);
    if (disk !== "0") args.push("--persistent-cache");
  }
  if (server.keepRunning) args.push("--idle-release", "off");
  return args;
}

/** True when a command line is Splash serving on `port` (either the launcher or the exec'd Python server). */
export function isSplashOn(commandLine: string, port: number): boolean {
  const tokens = commandLine.trim().split(/\s+/);
  if (tokens[0] === undefined || tokens[0] === "") return false;
  const bin = basename(tokens[0]);
  const isLauncher = bin === "splash" && tokens[1] === "serve";
  const serverModIndex = tokens.indexOf("-m");
  const binaryIndex = tokens.indexOf("--binary");
  const isServerModule =
    bin.startsWith("python") &&
    serverModIndex !== -1 &&
    tokens[serverModIndex + 1] === "server.server" &&
    binaryIndex !== -1 &&
    tokens[binaryIndex + 1] !== undefined &&
    basename(tokens[binaryIndex + 1]!) === "splash";
  if (!isLauncher && !isServerModule) return false;
  let found: number | null = null;
  tokens.forEach((token, i) => {
    if (token === "--port") found = Number(tokens[i + 1]);
    else if (token.startsWith("--port=")) found = Number(token.slice("--port=".length));
  });
  return (found ?? DEFAULT_SPLASH_PORT) === port;
}

export type SplashStatus = {
  ready: boolean;
  memoryBytes?: number;
  running?: number;
  waiting?: number;
};

export function parseSplashStatus(body: unknown): SplashStatus | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as {
    ready?: unknown;
    memory_actual?: { current_bytes?: unknown; allocated_bytes?: unknown };
    http?: { requests?: { active?: unknown } };
    admission?: { waiting?: unknown };
  };
  if (typeof record.ready !== "boolean") return undefined;
  const current = record.memory_actual?.current_bytes;
  const allocated = record.memory_actual?.allocated_bytes;
  const memoryBytes = typeof current === "number" ? current : typeof allocated === "number" ? allocated : undefined;
  const running = typeof record.http?.requests?.active === "number" ? record.http.requests.active : undefined;
  const waiting = typeof record.admission?.waiting === "number" ? record.admission.waiting : undefined;
  return {
    ready: record.ready,
    ...(memoryBytes !== undefined ? { memoryBytes } : {}),
    ...(running !== undefined ? { running } : {}),
    ...(waiting !== undefined ? { waiting } : {}),
  };
}

/** True only when Splash answers 200 on /ready (503 while weights load and warmup runs). */
export function probeSplashReady(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/ready", method: "GET" }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(false));
    req.end();
  });
}

export function readSplashStatus(port: number): Promise<SplashStatus | undefined> {
  return new Promise((resolve) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/status", method: "GET" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => {
        try {
          resolve(res.statusCode === 200 ? parseSplashStatus(JSON.parse(body)) : undefined);
        } catch {
          resolve(undefined);
        }
      });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(undefined));
    req.end();
  });
}
