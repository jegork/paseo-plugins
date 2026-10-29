import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { LineagePanel } from "./client/lineage-panel";
import { PR_SCREEN_ID, PrScreen } from "./client/pr-screen";
import { TreeSettingsScreen } from "./client/settings-screen";
import { TreeSurface } from "./client/tree-surface";

export default function contribute(client: PluginClientContext) {
  function Surface(props: PluginSurfaceProps) {
    return <TreeSurface {...props} onOpenSettings={() => client.openSettings("tree")} />;
  }

  const removeSettings = client.addSettingsScreen({
    id: "tree",
    title: "Tree settings",
    icon: "Settings",
    Component: TreeSettingsScreen,
  });
  const removeSurface = client.addSurface("tree", Surface);
  const removeSidebarItem = client.addSidebarItem({
    id: "tree",
    title: "Tree",
    icon: "ListTree",
    surface: "tree",
  });
  const removePanel = client.addWorkspacePanel({
    id: "lineage",
    title: "Lineage",
    icon: "CornerLeftUp",
    context: "agent",
    Component: LineagePanel,
  });
  const removeOpen = client.addCommandCenterItem({
    id: "open-tree",
    title: "Open agent tree",
    icon: "ListTree",
    keywords: ["agents", "handoff", "subagents", "navigate", "tabs"],
    context: "global",
    onSelect({ openSurface }) {
      openSurface("tree");
    },
  });
  const removePrScreen = client.addScreen({ id: PR_SCREEN_ID, title: "Open agent for PR", Component: PrScreen });
  const prKeywords = ["pull request", "pr", "github", "azure devops", "branch", "find"];
  const removeOpenPr = client.addCommandCenterItem({
    id: "open-agent-for-pr",
    title: "Open agent for PR…",
    icon: "GitPullRequest",
    keywords: prKeywords,
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: PR_SCREEN_ID });
    },
  });
  // a global item gets no workspace, so #123 needs this one to know the repo
  const removeOpenPrHere = client.addCommandCenterItem({
    id: "open-agent-for-pr-here",
    title: "Open agent for PR in this repo…",
    icon: "GitPullRequest",
    keywords: prKeywords,
    context: "workspace",
    onSelect({ openScreen, workspace }) {
      openScreen({ screenId: PR_SCREEN_ID, params: { workspaceId: workspace.id } });
    },
  });
  const removeConfigure = client.addCommandCenterItem({
    id: "configure-tree",
    title: "Configure agent tree",
    icon: "Settings",
    keywords: ["settings", "preferences", "tree"],
    context: "global",
    onSelect({ openSettings }) {
      openSettings("tree");
    },
  });

  return () => {
    removeOpenPrHere();
    removeOpenPr();
    removePrScreen();
    removeConfigure();
    removeOpen();
    removePanel();
    removeSidebarItem();
    removeSurface();
    removeSettings();
  };
}
