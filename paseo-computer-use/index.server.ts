import type { PluginServerContext } from "@getpaseo/plugin/server";
import { handlePermission } from "./server/approvals";
import { Driver } from "./server/driver";
import { ComputerUseSwitch, createSessionOpen, enabledAgents, isEnabled } from "./server/switch";
import { setComputerUseRpc, statusRpc, stopComputerUseRpc, SWITCH_KIND, SWITCH_VERSION } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  const driver = new Driver();
  const control = new ComputerUseSwitch();

  server.addHook("agent.open.before", createSessionOpen(() => driver.binary()));
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    await control.onTurnEnded(paseo.agents, agent.id);
  });
  // only agents this plugin gave the server: a cua-driver the user configured elsewhere keeps the provider's own prompts
  server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    if (!isEnabled(agent.metadata)) return;
    await handlePermission(paseo.agents, agent.id, request, (pids) => driver.appNames(pids));
  });

  server.handle(setComputerUseRpc, async ({ agentId, enabled }, { paseo }) => {
    const result = await control.set(paseo.agents, agentId, enabled);
    // the row tells the user when the change takes effect; reopening the session must not wait on it
    void paseo.agents
      .ref(agentId)
      .timeline.append({ type: "plugin", id: `switch-${Date.now()}`, kind: SWITCH_KIND, version: SWITCH_VERSION, data: result })
      .catch((error: unknown) => console.error(`[computer-use] timeline row failed: ${String(error)}`));
    return result;
  });

  server.handle(stopComputerUseRpc, async (_input, { paseo }) => {
    const result = await control.stopAll(paseo.agents);
    const body =
      result.failed === 0
        ? `Turned off for ${result.stopped} agent${result.stopped === 1 ? "" : "s"}.`
        : `Turned off for ${result.stopped + result.failed} agents. ${result.failed} could not be reopened and keep cua-driver until their session restarts.`;
    await server.notifications.send({ title: "Computer use stopped", body, key: `stop-${Date.now()}` }).catch((error: unknown) => {
      console.error(`[computer-use] notification failed: ${String(error)}`);
    });
    return result;
  });

  server.handle(statusRpc, async ({ refresh }, { paseo }) => ({
    driver: await driver.status(refresh === true),
    enabledAgents: await enabledAgents(paseo.agents),
  }));

  return () => {};
}
