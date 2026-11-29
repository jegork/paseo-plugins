import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createManager } from "./server/manager";

export default function contribute(server: PluginServerContext) {
  return createManager(server);
}
