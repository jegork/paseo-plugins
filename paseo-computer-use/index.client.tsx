import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { HoldCardRow } from "./client/hold-card";
import { ActionRow, SwitchRow } from "./client/record";
import { StatusItem } from "./client/status";
import {
  ACTION_KIND,
  ACTION_VERSION,
  actionItemSchema,
  HOLD_KIND,
  HOLD_VERSION,
  holdCardSchema,
  METADATA_KEY,
  setComputerUseRpc,
  stopComputerUseRpc,
  SWITCH_KIND,
  SWITCH_VERSION,
  switchItemSchema,
} from "./shared/contracts";
import { toActionItem } from "./shared/record";

interface ListedAgent {
  id: string;
  workspaceId?: string | null;
  background?: boolean;
  archivedAt?: string | null;
  metadata?: Record<string, JsonValue> | null;
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addTimelineTransformer({
      id: "cua-driver-actions",
      query: { itemType: "tool_call" },
      transform: ({ item }) => {
        const action = toActionItem(item);
        return action === null ? undefined : { items: [{ type: "plugin", id: `action-${item.callId}`, kind: ACTION_KIND, version: ACTION_VERSION, data: action }] };
      },
    }),
    client.addTimelineRenderer({ kind: ACTION_KIND, version: ACTION_VERSION, schema: actionItemSchema, Component: ActionRow }),
    client.addTimelineRenderer({ kind: HOLD_KIND, version: HOLD_VERSION, schema: holdCardSchema, Component: HoldCardRow }),
    client.addTimelineRenderer({ kind: SWITCH_KIND, version: SWITCH_VERSION, schema: switchItemSchema, Component: SwitchRow }),
    client.addSidebarHeaderItem({ id: "status", title: "Computer use", Component: StatusItem }),
    client.addSlashCommand({
      name: "computer",
      description: "Turn computer use on or off for this agent",
      argumentHint: "on|off",
      context: "agent",
      async onSubmit({ args, agent, rpc }) {
        const choice = args.trim().toLowerCase();
        if (choice !== "on" && choice !== "off") throw new Error("Use /computer on or /computer off");
        await rpc(setComputerUseRpc, { agentId: agent.id, enabled: choice === "on" });
      },
    }),
    client.addCommandCenterItem({
      id: "stop",
      title: "Stop computer use for every agent",
      icon: "OctagonX",
      keywords: ["computer use", "cua", "kill", "stop", "disable"],
      context: "global",
      async onSelect({ rpc }) {
        await rpc(stopComputerUseRpc, {});
      },
    }),
  ];

  // one pill per agent composer; its label follows the agent's stored switch
  const pills = new Map<string, PluginButtonRegistration>();
  let stopped = false;
  const lifetime = new AbortController();

  const register = (agent: ListedAgent) => {
    if (stopped) return;
    if (!agent.workspaceId || agent.background || agent.archivedAt) {
      pills.get(agent.id)?.remove();
      pills.delete(agent.id);
      return;
    }
    const enabled = agent.metadata?.[METADATA_KEY] === true;
    const button = {
      title: enabled ? "Computer use is on. Press to turn it off" : "Turn on computer use (cua-driver, actions need your OK) for this agent",
      icon: enabled ? "MousePointerClick" : "MouseOff",
      label: enabled ? "Computer use on" : "Computer use",
      behavior: {
        kind: "action" as const,
        async onPress() {
          await client.rpc(setComputerUseRpc, { agentId: agent.id, enabled: !enabled });
        },
      },
    };
    const existing = pills.get(agent.id);
    if (existing !== undefined) {
      existing.update(button);
      return;
    }
    pills.set(agent.id, client.addComposerPill({ id: "computer-use", workspaceId: agent.workspaceId, agentId: agent.id, button }));
  };

  const unregister = (agentId: string) => {
    pills.get(agentId)?.remove();
    pills.delete(agentId);
  };

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          const seen = new Set(entries.map(({ agent }) => agent.id));
          for (const id of [...pills.keys()]) if (!seen.has(id)) unregister(id);
          for (const { agent } of entries) register(agent);
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "remove") unregister(update.agentId);
          else register(update.agent);
        },
      });
    })
    .catch((error: unknown) => {
      if (!stopped) console.error("[computer-use] agent observation failed", error);
    });

  return () => {
    stopped = true;
    lifetime.abort();
    for (const pill of pills.values()) pill.remove();
    pills.clear();
    for (const remove of removers) remove();
  };
}
