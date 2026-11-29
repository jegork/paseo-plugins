import type { PluginServerContext } from "@getpaseo/plugin/server";
import { fileImpact } from "./server/file-impact";
import { impactReport } from "./server/impact";
import { startIndexJob } from "./server/index-job";
import { indexStatuses } from "./server/index-status";
import { searchSymbols } from "./server/search";
import { createSessionOpen } from "./server/session";
import { fileImpactRpc, impactReportRpc, searchSymbolsRpc } from "./shared/codegraph";
import { indexStatusesRpc, startIndexJobRpc } from "./shared/index-status";

export default function contribute(server: PluginServerContext) {
  server.handle(searchSymbolsRpc, searchSymbols);
  server.handle(impactReportRpc, impactReport);
  server.handle(fileImpactRpc, fileImpact);
  server.handle(indexStatusesRpc, indexStatuses);
  server.handle(startIndexJobRpc, startIndexJob);
  server.before("agent.session_open", createSessionOpen());
  return () => {};
}
