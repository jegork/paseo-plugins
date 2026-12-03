import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAzureBadges, loadDirectory, readAgentActivity, resolvePr, runCli } from "./server/pr-lookup";
import { azurePrBadges, resolvePrAgents } from "./shared/pr-rpc";
import { environmentsSettings } from "./shared/environments";
import { treeSettings } from "./shared/settings";
import { registerRenameSuggestions } from "./server/rename-suggestions";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(treeSettings);
  server.registerSettings(environmentsSettings);
  server.handle(resolvePrAgents, (input, { paseo }) =>
    resolvePr(input, { exec: runCli, loadDirectory: () => loadDirectory(paseo), readActivity: (agentId) => readAgentActivity(paseo, agentId) }),
  );
  server.handle(azurePrBadges, createAzureBadges(runCli));
  return registerRenameSuggestions(server, settings);
}
