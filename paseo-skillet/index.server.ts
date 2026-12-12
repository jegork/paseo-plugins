import type { PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { Skillet } from "./server/skillet";
import { availableRpc, checkRpc, jobRpc, overviewRpc, readRpc, runRpc, searchRpc, syncStatusRpc, usedRpc } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  const skillet = new Skillet(homedir());
  server.handle(overviewRpc, (_input, { paseo }) => skillet.overview(paseo));
  server.handle(readRpc, ({ scope, name }, { paseo }) => skillet.read(paseo, scope, name));
  server.handle(usedRpc, ({ agentId }, { paseo }) => skillet.used(paseo, agentId));
  server.handle(availableRpc, ({ agentId }, { paseo }) => skillet.available(paseo, agentId));
  server.handle(checkRpc, ({ force }, { paseo }) => skillet.check(paseo, force));
  server.handle(searchRpc, ({ query }, { paseo }) => skillet.search(paseo, query));
  server.handle(syncStatusRpc, () => skillet.syncStatus());
  server.handle(runRpc, ({ action }, { paseo }) => skillet.run(paseo, action));
  server.handle(jobRpc, ({ id }) => skillet.job(id));
  return () => {};
}
