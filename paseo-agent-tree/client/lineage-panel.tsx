import { useSettings, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { DEFAULT_TREE_SETTINGS, scaledSize, treeSettings } from "../shared/settings";
import { agentFamily, backgroundCount, displayTitle, modelLabel, type AgentEntry } from "../shared/tree";
import { agentState } from "./agent-row";
import { WorkspaceMeta } from "./branch-list";
import { useDirectory } from "./use-directory";
import { usePrBadges } from "./use-pr-badges";
import { workspaceContext } from "./workspace-context";

const line = { flexDirection: "row", alignItems: "center", gap: 7 } as const;

export function LineagePanel({ theme, layout, navigation, params: { agentId } }: PluginAgentPanelProps) {
  const { data, error, isPending, refetch } = useDirectory();
  const family = useMemo(() => data && agentFamily(data.entries, agentId), [data, agentId]);
  const badges = usePrBadges(data?.workspaces);
  const settings = useSettings(treeSettings);
  const values = settings.status === "ready" ? settings.values : DEFAULT_TREE_SETTINGS;
  const { colors } = theme;
  const size = (n: number) => scaledSize(n, values.textSize);
  const muted = { fontSize: size(12), color: colors.foregroundMuted };
  const title = { fontSize: size(14), color: colors.foreground, fontWeight: "600" } as const;
  const section = { gap: 5, paddingTop: 14, borderTopWidth: 1, borderColor: colors.border };
  const target = layout.compact ? 44 : 34;
  const body = { padding: layout.compact ? 14 : 16, gap: 16 };
  const screen = { flex: 1, backgroundColor: colors.surface0 };
  if (error || !family || !data) {
    return (
      <View style={[screen, body]}>
        <Text style={muted}>
          {isPending ? "Loading agent…" : error ? "Couldn’t load agent details." : "This agent is no longer available."}
        </Text>
        {!isPending ? (
          <Pressable accessibilityRole="button" onPress={() => void refetch()} style={{ ...line, minHeight: target }}>
            <Icon name="RefreshCw" size={15} color={colors.foreground} />
            <Text style={title}>Retry</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
  const { self, ancestors, children } = family;
  const { agent } = self;
  const { project, workspace } = workspaceContext(self, data);
  const { workspaceId } = workspace;
  const options = { theme, textSize: values.textSize, now: Date.now() };
  const state = agentState(agent, options);
  const tasks = backgroundCount(agent);
  const arrow = <Icon name="ArrowUpRight" size={15} color={colors.foregroundMuted} />;
  const openWorkspace = navigation && workspaceId ? () => navigation.openWorkspace({ workspaceId }) : undefined;
  const linkStyle = ({ pressed }: { pressed: boolean }) => ({ ...line, minHeight: target, opacity: pressed ? 0.6 : 1 });

  const relative = (entry: AgentEntry) => {
    const other = entry.agent;
    const status = agentState(other, options);
    const name = displayTitle(other);
    const elsewhere = (other.workspaceId ?? other.cwd) !== (agent.workspaceId ?? agent.cwd);
    return (
      <Pressable
        key={other.id}
        accessibilityRole="button"
        accessibilityLabel={`Open agent ${name}, ${status.label}, ${status.age}`}
        disabled={!navigation}
        onPress={() => navigation?.openAgent({ agentId: other.id })}
        style={({ pressed }) => ({ ...linkStyle({ pressed }), paddingVertical: values.density === "compact" ? 4 : 7 })}
      >
        {status.marker}
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ color: colors.foreground, fontSize: size(13) }} numberOfLines={3}>
            {name}
          </Text>
          <View style={line}>
            <Text style={{ ...muted, color: status.color }}>{status.label}</Text>
            {elsewhere ? (
              <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>
                {workspaceContext(entry, data).workspace.name}
              </Text>
            ) : null}
            <Text style={muted}>{status.age}</Text>
          </View>
        </View>
        {navigation ? arrow : null}
      </Pressable>
    );
  };

  return (
    <ScrollView key={agentId} style={screen} contentContainerStyle={body}>
      <View style={{ gap: 6 }}>
        <View style={line}>
          {state.marker}
          <Text style={{ ...muted, flex: 1, color: state.color, fontWeight: "500" }}>{state.label}</Text>
          <Text style={muted}>{state.age}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open agent ${displayTitle(agent)}`}
          disabled={!navigation}
          onPress={() => navigation?.openAgent({ agentId })}
          style={linkStyle}
        >
          <Text style={{ ...title, fontSize: size(16), flex: 1 }}>{displayTitle(agent)}</Text>
          {navigation ? arrow : null}
        </Pressable>
        {values.showModel ? <Text style={muted}>{modelLabel(agent)}</Text> : null}
        {tasks > 0 ? (
          <View style={line}>
            <Icon name="Activity" size={14} color={colors.statusSuccess} />
            <Text style={muted}>{tasks === 1 ? "1 background task" : `${tasks} background tasks`}</Text>
          </View>
        ) : null}
        {values.showLastError && agent.status === "error" && agent.lastError ? (
          <Text style={{ ...muted, color: colors.statusDanger }}>{agent.lastError}</Text>
        ) : null}
      </View>
      <View style={section}>
        {project !== workspace.name ? <Text style={muted}>{project}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open workspace ${workspace.name}`}
          disabled={!openWorkspace}
          onPress={openWorkspace}
          style={linkStyle}
        >
          <Icon name="Folder" size={15} color={colors.foregroundMuted} />
          <Text style={{ ...title, flex: 1 }}>{workspace.name}</Text>
          {openWorkspace ? arrow : null}
        </Pressable>
        <WorkspaceMeta options={options} badges={badges} workspace={workspace} showDiffStats={values.showDiffStats} wrapBranch />
      </View>
      {ancestors.length ? (
        <View style={section}>
          <Text accessibilityRole="header" style={title}>
            Handed off from
          </Text>
          {ancestors.map(relative)}
        </View>
      ) : null}
      {children.length ? (
        <View style={section}>
          <Text accessibilityRole="header" style={title}>{`Subagents (${children.length})`}</Text>
          {children.map(relative)}
        </View>
      ) : null}
      {!ancestors.length && !children.length ? <Text style={muted}>No handoffs or subagents.</Text> : null}
    </ScrollView>
  );
}
