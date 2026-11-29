import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { EngineStatusItem } from "./client/engine-status";
import { MemoryBrowser } from "./client/memory-browser";
import { MemorySummary, memorySummarySchema } from "./client/memory-summary";

const BROWSER_SCREEN = "memory";

function MemoryItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarRow icon="Brain" active={currentScreen?.screenId === BROWSER_SCREEN} onPress={() => openScreen({ screenId: BROWSER_SCREEN })} />;
}

export default function contribute(client: PluginClientContext) {
  client.addTimelineRenderer({ kind: "memory-summary", version: 1, schema: memorySummarySchema, Component: MemorySummary });
  client.addSidebarHeaderItem({ id: "agentmemory-engine", title: "Memory engine", Component: EngineStatusItem });
  client.addScreen({ id: BROWSER_SCREEN, title: "Memory", Component: MemoryBrowser });
  client.addSidebarHeaderItem({ id: "agentmemory-browser", title: "Memory", Component: MemoryItem });
  client.addCommandCenterItem({
    id: "open-memory-workspace",
    title: "Browse memory for this project",
    icon: "Brain",
    keywords: ["agentmemory", "memories", "lessons"],
    context: "workspace",
    onSelect({ workspace, openScreen }) {
      openScreen({ screenId: BROWSER_SCREEN, params: { cwd: workspace.directory } });
    },
  });
  client.addCommandCenterItem({
    id: "open-memory",
    title: "Browse memory",
    icon: "Brain",
    keywords: ["agentmemory", "memories", "lessons"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: BROWSER_SCREEN });
    },
  });
  return () => {};
}
