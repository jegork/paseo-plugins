import type { PluginHookContext, PluginServerContext } from "@getpaseo/plugin/server";
import { handlePermission } from "./server/approvals";
import { McpChild } from "./server/child";
import { Driver } from "./server/driver";
import { Holds } from "./server/holds";
import { ProxyServer } from "./server/http";
import { handleMessage } from "./server/proxy";
import { ComputerUseSwitch, createSessionOpen, enabledAgents, isEnabled } from "./server/switch";
import {
  decideHoldRpc,
  HOLD_KIND,
  HOLD_VERSION,
  setComputerUseRpc,
  statusRpc,
  stopComputerUseRpc,
  SWITCH_KIND,
  SWITCH_VERSION,
} from "./shared/contracts";

type Paseo = PluginHookContext["paseo"];

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function contribute(server: PluginServerContext) {
  const driver = new Driver();
  const control = new ComputerUseSwitch();
  // the proxy outlives any one hook or handler, so it keeps the latest api they were given
  let api: Paseo | null = null;
  const remember = (paseo: Paseo) => {
    api = paseo;
    return paseo;
  };
  const paseo = (): Paseo => {
    if (api === null) throw new Error("Paseo is not ready yet");
    return api;
  };

  const children = new Map<string, McpChild>();
  // agent snapshots carry no parent, so it is learned from the turn hook, which fires before any call
  const parents = new Map<string, string | null>();
  const stopAgent = (agentId: string) => {
    holds.expireFor(agentId);
    holds.revoke(agentId);
    proxy.forget(agentId);
    const child = children.get(agentId);
    children.delete(agentId);
    parents.delete(agentId);
    void child?.close();
  };

  const holds = new Holds({
    async show(agentId, card) {
      await paseo().agents.ref(agentId).timeline.append({ type: "plugin", id: `${HOLD_KIND}-${card.id}`, kind: HOLD_KIND, version: HOLD_VERSION, data: card });
    },
    async notify(agentId, card) {
      const body = `${card.action}${card.app !== null ? ` in ${card.app}` : ""}${card.text !== null ? `: "${card.text.slice(0, 80)}"` : ""}`;
      await server.notifications.send({ title: "Computer use needs your OK", body, key: `hold-${card.id}`, open: { type: "agent", agentId } });
    },
    async send(agentId, text) {
      await paseo().agents.ref(agentId).send(text);
    },
  });

  const proxy = new ProxyServer((agentId, request) =>
    handleMessage(
      {
        holds,
        child(id) {
          let child = children.get(id);
          if (child === undefined) {
            // the endpoint is only handed out once a binary was found
            child = new McpChild(driverBinary ?? "cua-driver", ["mcp"]);
            children.set(id, child);
          }
          return child;
        },
        appNames: (pids) => driver.appNames(pids),
        parentOf: async (id) => parents.get(id) ?? null,
      },
      agentId,
      request,
    ),
  );
  let driverBinary: string | null = null;
  const started = proxy.start().then(
    () => true,
    (error: unknown) => {
      console.error(`[computer-use] approval proxy did not start, so no agent gets computer use: ${message(error)}`);
      return false;
    },
  );

  const open = createSessionOpen(async (agentId) => {
    if (!(await started)) return null;
    driverBinary = await driver.binary();
    if (driverBinary === null) return null;
    return { type: "http", url: proxy.urlFor(agentId) };
  });
  server.addHook("agent.open.before", async (payload, context) => {
    remember(context.paseo);
    return open(payload);
  });
  server.addHook("agent.turn.before", async ({ agent }, context) => {
    remember(context.paseo);
    parents.set(agent.id, agent.parentAgentId);
  });
  server.addHook("agent.turn.after", async ({ agent }, context) => {
    await control.onTurnEnded(remember(context.paseo).agents, agent.id);
  });
  server.addHook("agent.permission.before", async ({ agent, request }, context) => {
    if (!isEnabled(agent.metadata)) return;
    await handlePermission(remember(context.paseo).agents, agent.id, request);
  });
  server.addHook("agent.close.after", async ({ agent }) => {
    stopAgent(agent.id);
  });
  server.addHook("agent.archive.after", async ({ agent }) => {
    stopAgent(agent.id);
  });

  server.handle(decideHoldRpc, ({ agentId, id, decision }, context) => {
    remember(context.paseo);
    return holds.decide(agentId, id, decision);
  });

  server.handle(setComputerUseRpc, async ({ agentId, enabled }, context) => {
    const agents = remember(context.paseo).agents;
    if (!enabled) stopAgent(agentId);
    const result = await control.set(agents, agentId, enabled);
    // the row tells the user when the change takes effect; reopening the session must not wait on it
    void agents
      .ref(agentId)
      .timeline.append({ type: "plugin", id: `switch-${Date.now()}`, kind: SWITCH_KIND, version: SWITCH_VERSION, data: result })
      .catch((error: unknown) => console.error(`[computer-use] timeline row failed: ${message(error)}`));
    return result;
  });

  server.handle(stopComputerUseRpc, async (_input, context) => {
    const agents = remember(context.paseo).agents;
    for (const agentId of await enabledAgents(agents)) stopAgent(agentId);
    // agents switched off earlier may still hold a child or a grant
    for (const agentId of [...children.keys()]) stopAgent(agentId);
    holds.expireAll();
    holds.revoke();
    const result = await control.stopAll(agents);
    const body =
      result.failed === 0
        ? `Turned off for ${result.stopped} agent${result.stopped === 1 ? "" : "s"}.`
        : `Turned off for ${result.stopped + result.failed} agents. ${result.failed} could not be reopened, but their calls are refused until they restart.`;
    await server.notifications.send({ title: "Computer use stopped", body, key: `stop-${Date.now()}` }).catch((error: unknown) => {
      console.error(`[computer-use] notification failed: ${message(error)}`);
    });
    return result;
  });

  server.handle(statusRpc, async ({ refresh }, context) => ({
    driver: await driver.status(refresh === true),
    enabledAgents: await enabledAgents(remember(context.paseo).agents),
  }));

  return async () => {
    holds.expireAll();
    await Promise.all([...children.values()].map((child) => child.close()));
    children.clear();
    await proxy.close();
  };
}
