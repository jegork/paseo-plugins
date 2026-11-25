import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createBridge } from "./server/bridge.server";
import { keepEngine } from "./server/engine";
import { configFromEnv } from "./shared/bridge";

export default function contribute(server: PluginServerContext) {
  const stopBridge = createBridge(server);
  const stopEngine = keepEngine(server, configFromEnv(process.env).url);
  return () => {
    stopBridge();
    stopEngine();
  };
}
