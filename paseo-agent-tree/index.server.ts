import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAzureBadges, loadDirectory, resolvePr, runCli } from "./server/pr-lookup";
import { azurePrBadges, resolvePrAgents } from "./shared/pr-rpc";
import { treeSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(treeSettings);
  server.handle(resolvePrAgents, (input, { paseo }) =>
    resolvePr(input, { exec: runCli, loadDirectory: () => loadDirectory(paseo) }),
  );
  server.handle(azurePrBadges, createAzureBadges(runCli));
  return () => {};
}
