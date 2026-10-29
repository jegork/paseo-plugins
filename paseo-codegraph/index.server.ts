import type { PluginServerContext } from "@getpaseo/plugin/server";
import { fileImpact } from "./server/file-impact";
import { impactReport } from "./server/impact";
import { searchSymbols } from "./server/search";
import { createSessionOpen } from "./server/session";
import { fileImpactRpc, impactReportRpc, searchSymbolsRpc } from "./shared/codegraph";

export default function contribute(server: PluginServerContext) {
  server.handle(searchSymbolsRpc, searchSymbols);
  server.handle(impactReportRpc, impactReport);
  server.handle(fileImpactRpc, fileImpact);
  server.before("agent.session_open", createSessionOpen());
  return () => {};
}
