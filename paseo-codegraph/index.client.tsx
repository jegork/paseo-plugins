import type { PluginClientContext } from "@getpaseo/plugin/client";
import { FileImpactPanel } from "./client/file-panel";
import { INDEX_SCREEN_ID, IndexBadge, IndexScreen } from "./client/index-status";
import { ImpactPanel } from "./client/panel";
import { symbolAttachments } from "./shared/codegraph";

/** languages codegraph indexes; others only ever reach the not-indexed state */
const SOURCE_EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "kts", "scala", "cs", "rb", "php", "swift", "dart", "c", "h", "cc", "cpp", "hpp", "m", "mm", "lua", "vue", "svelte"];

export default function contribute(client: PluginClientContext) {
  client.addAttachmentSource(symbolAttachments);
  client.addWorkspacePanel({
    id: "impact",
    title: "Impact",
    icon: "Waypoints",
    context: "workspace",
    locations: ["explorer", "workspace"],
    Component: ImpactPanel,
  });
  client.addFilePanel({
    id: "impact",
    title: "Impact",
    icon: "Waypoints",
    files: { extensions: SOURCE_EXTENSIONS },
    Component: FileImpactPanel,
  });
  client.addCommandCenterItem({
    id: "open-impact",
    title: "Open impact panel",
    icon: "Waypoints",
    keywords: ["codegraph", "impact", "affected", "dependents", "tests"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("impact");
    },
  });
  client.addScreen({ id: INDEX_SCREEN_ID, title: "CodeGraph index", Component: IndexScreen });
  // apps older than the badge API have no addWorkspaceRowBadgeItem
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    client.addWorkspaceRowBadgeItem({ id: "index-health", title: "CodeGraph index", icon: "Waypoints", Component: IndexBadge });
  }
  client.addCommandCenterItem({
    id: "index-project",
    title: "Index this project with CodeGraph",
    icon: "Waypoints",
    keywords: ["codegraph", "index", "init", "sync", "stale"],
    context: "workspace",
    onSelect({ openScreen, workspace }) {
      openScreen({ screenId: INDEX_SCREEN_ID, params: { workspaceId: workspace.ref.id } });
    },
  });
  client.addCommandCenterItem({
    id: "sync-index",
    title: "Sync CodeGraph index",
    icon: "RefreshCw",
    keywords: ["codegraph", "index", "sync", "stale", "status"],
    context: "workspace",
    onSelect({ openScreen, workspace }) {
      openScreen({ screenId: INDEX_SCREEN_ID, params: { workspaceId: workspace.ref.id } });
    },
  });
  return () => {};
}
