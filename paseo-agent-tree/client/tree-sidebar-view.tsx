import type { PluginSidebarViewProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useAgents, useHosts } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { TreeSurface } from "./tree-surface";

interface TreeSidebarViewProps extends PluginSidebarViewProps {
  readonly onOpenSettings: () => void;
}

// a sidebar view navigates by ref, and refs only come from the app's own agent list
export function TreeSidebarView({ theme, layout, navigation, onOpenSettings }: TreeSidebarViewProps) {
  const refs = useAgents();
  const byId = useMemo(() => new Map(refs.map((ref) => [ref.id, ref] as const)), [refs]);
  const hosts = useHosts();
  const host = hosts.find((candidate) => candidate.status === "online") ?? hosts[0];
  const surfaceNavigation = useMemo(
    () =>
      ({
        openAgent: ({ agentId }: { agentId: string }) => {
          const ref = byId.get(agentId);
          if (ref) navigation.openAgent(ref);
        },
      }) as PluginSurfaceProps["navigation"],
    [byId, navigation],
  );
  return (
    <TreeSurface
      theme={theme}
      // the sidebar is narrow even on a wide window
      layout={{ ...layout, compact: true }}
      navigation={surfaceNavigation}
      host={{ id: host?.serverId ?? "", label: host?.label ?? "this host" }}
      onOpenSettings={onOpenSettings}
      sidebar
    />
  );
}
