import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { DownloadedModel, ServerConfig } from "../shared/servers";
import { isSplashOn } from "./splash";

export const MLX_HOME = join(homedir(), ".mlx-serve");
export const MODELS_DIR = join(MLX_HOME, "models");
export const LOGS_DIR = join(MLX_HOME, "logs");
const DEFAULT_PORT = 11234;

/** mlx-serve's own log, which it writes per port unless --log-file says otherwise. */
export const serverLogPath = (port: number) => join(LOGS_DIR, `mlx-serve-${port}.log`);
/** stdout and stderr of a server this plugin started, for failures before mlx-serve opens its own log. */
export const startLogPath = (port: number) => join(LOGS_DIR, `paseo-${port}.out.log`);
export const pidPath = (port: number) => join(LOGS_DIR, `paseo-${port}.pid`);

// a GUI-launched daemon may not have Homebrew on its PATH
export const CHILD_PATH = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":");

export function mlxServeBin(): string {
  for (const candidate of ["/opt/homebrew/bin/mlx-serve", "/usr/local/bin/mlx-serve"]) if (existsSync(candidate)) return candidate;
  return "mlx-serve";
}

export function buildServeArgs(server: ServerConfig, modelsDir = MODELS_DIR): string[] {
  const args = ["--model", join(modelsDir, server.model), "--serve", "--host", "127.0.0.1", "--port", String(server.port), "--metrics"];
  if (server.ctxSize !== undefined) args.push("--ctx-size", String(server.ctxSize));
  if (server.kvQuant !== undefined) args.push("--kv-quant", server.kvQuant);
  if (server.prefixCacheMem !== undefined) args.push("--prefix-cache-mem", server.prefixCacheMem);
  if (server.prefixCacheDisk !== undefined) args.push("--prefix-cache-disk", server.prefixCacheDisk);
  if (server.prefillChunk !== undefined) args.push("--prefill-chunk", String(server.prefillChunk));
  return args;
}

/** True when a full command line is mlx-serve itself serving on `port`. */
export function isMlxServeOn(commandLine: string, port: number): boolean {
  const tokens = commandLine.trim().split(/\s+/);
  if (tokens[0] === undefined || basename(tokens[0]) !== "mlx-serve") return false;
  let found: number | null = null;
  tokens.forEach((token, i) => {
    if (token === "--port") found = Number(tokens[i + 1]);
    else if (token.startsWith("--port=")) found = Number(token.slice("--port=".length));
  });
  return (found ?? DEFAULT_PORT) === port;
}

export function parseList(output: string): DownloadedModel[] {
  const models: DownloadedModel[] = [];
  for (const line of output.split("\n")) {
    if (line.startsWith("[") || line.startsWith("NAME") || line.trim() === "") continue;
    const [name, type, size] = line.trim().split(/\s{2,}/);
    if (name && type && size) models.push({ name, type, size });
  }
  return models;
}

const pullSegment = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** Null for a short name (gemma4:26b) or an HF org/repo; else why it is refused. */
export function pullRefError(ref: string): string | null {
  const [path = "", tag, ...rest] = ref.split(":");
  const parts = path.split("/");
  const ok =
    rest.length === 0 &&
    parts.length <= 2 &&
    parts.every((part) => pullSegment.test(part) && part !== "..") &&
    (tag === undefined || pullSegment.test(tag));
  return ok ? null : "Use a short name like gemma4:26b or a Hugging Face org/repo.";
}

/** The last progress line of a pull's output; progress bars rewrite the line with \r. */
export function parsePullProgress(chunk: string): { line: string; percent?: number } {
  const lines = chunk.split(/[\r\n]/).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("[mem]"));
  const line = lines.at(-1) ?? "";
  const percents = [...line.matchAll(/(\d+(?:\.\d+)?)%/g)];
  const last = percents.at(-1);
  return last ? { line, percent: Number(last[1]) } : { line };
}

const TAIL_BYTES = 64 * 1024;

export async function tailFile(path: string, lines: number): Promise<string[]> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    return [];
  }
  const handle = await open(path, "r");
  try {
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const all = buffer.toString("utf8").split("\n");
    if (all.at(-1) === "") all.pop();
    // the first line may be cut in half when the read started mid-file
    if (start > 0) all.shift();
    return all.slice(-lines);
  } finally {
    await handle.close();
  }
}

function run(command: string, args: string[], timeout = 5_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout, env: { ...process.env, PATH: CHILD_PATH }, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (error && typeof error.code !== "number" ? error.message : "")) });
    });
  });
}

export type PortOwner =
  | { kind: "free" }
  | { kind: "mlx-serve"; pid: number; command: string }
  | { kind: "splash"; pid: number; command: string }
  | { kind: "other"; pid: number; command: string };

/** Who listens on a TCP port, read with lsof and ps. */
export async function inspectPort(port: number): Promise<PortOwner> {
  const lsof = await run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"]);
  const pid = lsof.stdout
    .split("\n")
    .filter((line) => line.startsWith("p"))
    .map((line) => Number(line.slice(1)))
    .find(Number.isInteger);
  if (pid === undefined) return { kind: "free" };
  const ps = await run("/bin/ps", ["-o", "command=", "-p", String(pid)]);
  const command = ps.stdout.trim();
  if (isMlxServeOn(command, port)) return { kind: "mlx-serve", pid, command };
  if (isSplashOn(command, port)) return { kind: "splash", pid, command };
  return { kind: "other", pid, command: command || `pid ${pid}` };
}

export async function listDownloaded(): Promise<{ models: DownloadedModel[]; error?: string }> {
  const result = await run(mlxServeBin(), ["list"], 15_000);
  if (result.code !== 0) return { models: [], error: result.stderr.trim() || `mlx-serve list exited with ${result.code}.` };
  return { models: parseList(result.stdout) };
}

export type MlxProps = { memoryBytes?: number };

/** MLX's active memory from GET /props, when the server answers it. */
export function readProps(port: number): Promise<MlxProps> {
  return new Promise((resolve) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/props", method: "GET" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => {
        try {
          const bytes = (JSON.parse(body) as { memory?: { active_bytes?: unknown } }).memory?.active_bytes;
          resolve(res.statusCode === 200 && typeof bytes === "number" ? { memoryBytes: bytes } : {});
        } catch {
          resolve({});
        }
      });
    });
    req.setTimeout(2_000, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve({}));
    req.end();
  });
}
