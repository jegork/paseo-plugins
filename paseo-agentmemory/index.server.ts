import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createBridge } from "./server/bridge.server";
import { handleBrowser } from "./server/browser.server";
import { keepEngine } from "./server/engine";
import { configFromEnv } from "./shared/bridge";

export default function contribute(server: PluginServerContext) {
  const stopBridge = createBridge(server);
  const { url } = configFromEnv(process.env);
  const stopEngine = keepEngine(server, url);
  handleBrowser(server, url);
  return () => {
    stopBridge();
    stopEngine();
  };
}
