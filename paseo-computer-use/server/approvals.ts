import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { classifyTool, cuaToolName, describeAction, shorten, targetPid } from "../shared/actions";
import { APPROVAL_KIND, APPROVAL_VERSION, type ApprovalItem } from "../shared/contracts";

/** the tool input a permission request carries: `input`, or the raw input of an unknown-detail tool call */
export function permissionInput(request: AgentPermissionRequest): unknown {
  if (request.input !== undefined) return request.input;
  return request.detail?.type === "unknown" ? request.detail.input : undefined;
}

export type ApprovalDecision = { kind: "ignore" } | { kind: "allow"; item: ApprovalItem } | { kind: "ask"; item: ApprovalItem };

/**
 * Codex asks for MCP approval through an elicitation that names the server but not the tool or its
 * arguments, so it can never be told apart from an action and always waits for the user.
 */
function codexElicitation(request: AgentPermissionRequest): ApprovalItem | null {
  if (request.name !== "CodexMcpElicitation") return null;
  const server = request.metadata?.serverName;
  if (typeof server !== "string" || cuaToolName(`${server}.x`) === null) return null;
  return { tool: "unknown", action: "cua-driver call", app: null, detail: request.description ? shorten(request.description, 120) : null, outcome: "asked" };
}

/** what to do with a permission request: cua-driver reads pass, cua-driver actions wait for the user */
export function decide(request: AgentPermissionRequest, apps: Record<number, string>): ApprovalDecision {
  if (request.kind !== "tool") return { kind: "ignore" };
  const elicitation = codexElicitation(request);
  if (elicitation !== null) return { kind: "ask", item: elicitation };
  const tool = cuaToolName(request.name);
  if (tool === null) return { kind: "ignore" };
  const input = permissionInput(request);
  const item: Omit<ApprovalItem, "outcome"> = { tool, ...describeAction(tool, input, apps) };
  return classifyTool(tool) === "read" ? { kind: "allow", item: { ...item, outcome: "allowed-read" } } : { kind: "ask", item: { ...item, outcome: "asked" } };
}

/** pids worth resolving to app names before describing the request */
export function requestPids(request: AgentPermissionRequest): number[] {
  const input = permissionInput(request);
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

/**
 * Allows cua-driver reads at once. Actions stay pending for the user's own prompt, with a timeline
 * row above it that says what the call will do and in which app.
 */
export async function handlePermission(
  agents: Agents,
  agentId: string,
  request: AgentPermissionRequest,
  appNames: (pids: number[]) => Promise<Record<number, string>>,
): Promise<ApprovalDecision> {
  if (decide(request, {}).kind === "ignore") return { kind: "ignore" };
  const decision = decide(request, await appNames(requestPids(request)));
  if (decision.kind === "ignore") return decision;
  const agent = agents.ref(agentId);
  if (decision.kind === "allow") {
    try {
      await agent.respondToPermission({ requestId: request.id, response: { behavior: "allow" } });
    } catch (error) {
      // the user may answer the prompt first; their answer stands
      console.error(`[computer-use] could not allow ${decision.item.tool}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return decision;
  }
  await agent.timeline.append({ type: "plugin", id: `approval-${request.id}`, kind: APPROVAL_KIND, version: APPROVAL_VERSION, data: decision.item });
  return decision;
}
