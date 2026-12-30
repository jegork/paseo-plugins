import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import { BUCKETS } from "./shared/tree";
import { InboxSummary } from "./client/inbox-summary";
import { LineagePanel } from "./client/lineage-panel";
import { PR_SCREEN_ID, PrScreen } from "./client/pr-screen";
import { TreeSettingsScreen } from "./client/settings-screen";
import { TreeSidebarView } from "./client/tree-sidebar-view";
import { TreeSurface } from "./client/tree-surface";

export default function contribute(client: PluginClientContext) {
  function Surface(props: PluginScreenProps) {
    const { view } = props.params;
    const route =
      view === "tree" || view === "inbox"
        ? ({
            view,
            select: (next: "tree" | "inbox") => client.openScreen({ screenId: "tree", params: { ...props.params, view: next } }),
          } as const)
        : undefined;
    return (
      <TreeSurface
        {...props}
        key={props.params.shortcut ?? (route ? "shortcut" : "default")}
        initialBucket={BUCKETS.find((bucket) => bucket === props.params.bucket)}
        route={route}
        onOpenSettings={() => client.openSettings("tree")}
      />
    );
  }

  function SidebarView(props: PluginSidebarViewProps) {
    return <TreeSidebarView {...props} onOpenSettings={() => client.openSettings("tree")} />;
  }

  const removeSidebarView = client.addSidebarView({
    id: "tree",
    title: "Tree",
    description: "Agents nested under the agent that spawned them, by project and workspace, with each workspace's PR",
    Component: SidebarView,
  });
  const removeSettings = client.addSettingsScreen({
    id: "tree",
    title: "Tree settings",
    icon: "Settings",
    Component: TreeSettingsScreen,
  });
  const removeSurface = client.addScreen({
    id: "tree",
    title: (params) => (params.view === "inbox" ? "Inbox" : "Tree"),
    Component: Surface,
  });
  const removeSidebarItem = client.addSidebarHeaderItem({ id: "tree", title: "Tree", Component: InboxSummary });
  const removePanel = client.addAgentPanel({
    id: "lineage",
    title: "Lineage",
    icon: "CornerLeftUp",
    locations: ["workspace", "explorer"],
    Component: LineagePanel,
  });
  // explorer's + menu only lists workspace panels; this command supplies the focused agent
  const removeLineageCommand = client.addCommandCenterItem({
    id: "open-lineage",
    title: "Open Lineage in Explorer",
    icon: "CornerLeftUp",
    keywords: ["parent", "handoff", "subagents", "workspace"],
    context: "agent",
    onSelect({ openPanel }) {
      openPanel("lineage", { location: "explorer" });
    },
  });
  const removeOpen = client.addCommandCenterItem({
    id: "open-tree",
    title: "Open agent tree",
    icon: "ListTree",
    keywords: ["agents", "handoff", "subagents", "navigate", "tabs"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "tree" });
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
    removeSidebarView();
    removeOpenPrHere();
    removeOpenPr();
    removePrScreen();
    removeConfigure();
    removeOpen();
    removeLineageCommand();
    removePanel();
    removeSidebarItem();
    removeSurface();
    removeSettings();
  };
}
