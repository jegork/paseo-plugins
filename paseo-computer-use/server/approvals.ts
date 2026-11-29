import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { parseToolName, SERVER_NAME, targetPid } from "../shared/actions";

/**
 * The provider's own prompt for a call to the plugin's proxy. The proxy already holds every action
 * for the user, so answering here would only ask twice. Codex asks through an elicitation that names
 * the server and not the tool.
 */
export function isProxyRequest(request: AgentPermissionRequest): boolean {
  if (request.kind !== "tool") return false;
  if (request.name === "CodexMcpElicitation") return request.metadata?.serverName === SERVER_NAME;
  return parseToolName(request.name)?.server === "proxy";
}

/** pids a tool input targets, its own and each run_steps step's */
export function inputPids(input: unknown): number[] {
  const pids = [targetPid(input)];
  const steps = (input as { steps?: unknown } | undefined)?.steps;
  if (Array.isArray(steps)) {
    for (const step of steps) {
      const entry = step as Record<string, unknown> | null;
      if (entry === null || typeof entry !== "object") continue;
      pids.push(targetPid(entry.args ?? entry), ...Object.values(entry).map(targetPid));
    }
  }
  return [...new Set(pids.filter((pid): pid is number => pid !== null))];
}

type Agents = Pick<PluginHookContext["paseo"]["agents"], "ref">;

/** allows the provider's prompt for a proxy call; any other request is left to Paseo */
export async function handlePermission(agents: Agents, agentId: string, request: AgentPermissionRequest): Promise<boolean> {
  if (!isProxyRequest(request)) return false;
  try {
    await agents.ref(agentId).respondToPermission({ requestId: request.id, response: { behavior: "allow" } });
  } catch (error) {
    // the user may answer the prompt first; their answer stands
    console.error(`[computer-use] could not allow ${request.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return true;
}
