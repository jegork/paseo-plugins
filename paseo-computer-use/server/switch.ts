import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { PluginHookContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { SERVER_NAME } from "../shared/actions";
import { METADATA_KEY, type SwitchResult } from "../shared/contracts";

export function isEnabled(metadata: Readonly<Record<string, JsonValue>> | null | undefined): boolean {
  return metadata?.[METADATA_KEY] === true;
}

/** providers Paseo launches without plugin MCP servers; giving them one fails the whole launch */
export const NO_MCP_PROVIDERS = new Set(["pi"]);

export type ProxyEndpoint = { type: "http"; url: string };

/**
 * Adds the approval proxy, as the `cua` MCP server, to the sessions of agents that have computer use
 * on. `endpoint` is null when the proxy cannot serve this agent (no cua-driver, or the proxy is
 * down); the session then opens without computer use rather than with an unguarded driver.
 */
export function createSessionOpen(endpoint: (agentId: string) => Promise<ProxyEndpoint | null>) {
  return async ({ request }: { request: PluginSessionOpenRequest }): Promise<PluginSessionOpenRequest | void> => {
    if (request.purpose === "history" || !isEnabled(request.metadata)) return;
    if (NO_MCP_PROVIDERS.has(request.provider)) {
      console.error(`[computer-use] agent ${request.agentId} has computer use on, but ${request.provider} agents cannot use MCP servers`);
      return;
    }
    const server = await endpoint(request.agentId);
    if (server === null) {
      console.error(`[computer-use] agent ${request.agentId} has computer use on, but the approval proxy cannot serve it`);
      return;
    }
    return { ...request, mcpServers: { ...request.mcpServers, [SERVER_NAME]: server } };
  };
}

type Agents = Pick<PluginHookContext["paseo"]["agents"], "list" | "ref">;

const PAGE_LIMIT = 200;
const MAX_PAGES = 25;

/** ids of the unarchived agents that have computer use on */
export async function enabledAgents(agents: Agents): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await agents.list({
      filter: { includeBackground: true },
      page: cursor === undefined ? { limit: PAGE_LIMIT } : { limit: PAGE_LIMIT, cursor },
    });
    for (const { agent } of result.entries) {
      if (isEnabled(agent.metadata) && !agent.archivedAt) ids.push(agent.id);
    }
    if (!result.pageInfo.hasMore || result.pageInfo.nextCursor === null) break;
    cursor = result.pageInfo.nextCursor;
  }
  return ids;
}

/**
 * Stores the switch on the agent and reopens its session so the MCP server comes or goes.
 * Turning it on mid-turn waits for the turn to end; turning it off never waits.
 */
export class ComputerUseSwitch {
  /** agents whose session reopens when their running turn ends */
  readonly pending = new Set<string>();

  async set(agents: Agents, agentId: string, enabled: boolean): Promise<SwitchResult> {
    const agent = agents.ref(agentId);
    await agent.setMetadata({ [METADATA_KEY]: enabled ? true : null });
    const snapshot = (await agent.refresh())?.agent ?? null;
    if (snapshot === null || snapshot.status === "closed") {
      this.pending.delete(agentId);
      return { enabled, applied: "next-open" };
    }
    if (enabled && snapshot.status === "running") {
      this.pending.add(agentId);
      return { enabled, applied: "after-turn" };
    }
    this.pending.delete(agentId);
    try {
      await agent.reload();
      return { enabled, applied: "now" };
    } catch (error) {
      console.error(`[computer-use] reopening agent ${agentId} failed: ${error instanceof Error ? error.message : String(error)}`);
      return { enabled, applied: "reopen-failed" };
    }
  }

  async onTurnEnded(agents: Agents, agentId: string): Promise<void> {
    if (!this.pending.delete(agentId)) return;
    await agents.ref(agentId).reload();
  }

  /** turns computer use off for every agent and reopens their sessions without it */
  async stopAll(agents: Agents): Promise<{ stopped: number; failed: number }> {
    const ids = await enabledAgents(agents);
    this.pending.clear();
    const results = await Promise.allSettled(ids.map((id) => this.set(agents, id, false)));
    let failed = 0;
    for (const result of results) {
      if (result.status === "fulfilled" && result.value.applied !== "reopen-failed") continue;
      failed += 1;
      if (result.status === "rejected") console.error(`[computer-use] stop failed: ${String(result.reason)}`);
    }
    return { stopped: ids.length - failed, failed };
  }
}
