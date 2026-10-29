import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { exec, resolveIndexRoot } from "./cli";
import { diffImpactTool } from "./diff-impact";

const CACHE_TTL_MS = 60_000;

export const MCP_SERVER_NAME = "codegraph";

function ttlCache<T>(load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return (key) => {
    const hit = entries.get(key);
    if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
    const value = load(key);
    entries.set(key, { at: Date.now(), value });
    return value;
  };
}

/**
 * Gives agents in an indexed project the codegraph MCP server and the diff impact tool.
 * The hook fires on every open and resume, so the index lookup and the binary probe are cached.
 */
export function createSessionOpen() {
  const indexRoot = ttlCache(resolveIndexRoot);
  // a stale shim on PATH spawns but exits non-zero, so probe it instead of only looking it up
  const available = ttlCache(async () => (await exec("codegraph", ["--version"], { timeoutMs: 5_000 })).code === 0);

  return async ({ request }: { request: PluginSessionOpenRequest }): Promise<PluginSessionOpenRequest | void> => {
    if (request.purpose === "history") return;
    const root = await indexRoot(request.cwd);
    if (root === null || !(await available(""))) return;
    const mcpServers =
      MCP_SERVER_NAME in request.mcpServers
        ? request.mcpServers
        : { ...request.mcpServers, [MCP_SERVER_NAME]: { type: "stdio" as const, command: "codegraph", args: ["serve", "--mcp", "-p", root] } };
    const tools = request.tools.some((tool) => tool.name === diffImpactTool.name) ? request.tools : [...request.tools, diffImpactTool];
    return { ...request, mcpServers, tools };
  };
}
