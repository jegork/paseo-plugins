import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { usePaseo, useSettings } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { DEFAULT_TREE_SETTINGS, treeSettings } from "../shared/settings";
import { buildTree, countByBucket, mergedWorkspaceIds, sweepableAgentIds, type Bucket, type ProjectGroup, type WorkspaceGroup } from "../shared/tree";
import { AgentRow, type RowOptions } from "./agent-row";
import { useDirectory } from "./use-directory";
import { usePrBadges, type PrBadge } from "./use-pr-badges";

const CHIPS: readonly { id: Bucket | null; label: string; key: Bucket | "all" }[] = [
  { id: null, label: "All", key: "all" },
  { id: "attention", label: "Attention", key: "attention" },
  { id: "running", label: "Running", key: "running" },
  { id: "idle", label: "Idle", key: "idle" },
  { id: "closed", label: "Closed", key: "closed" },
];

function toggle(keys: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

export interface TreeSurfaceProps extends PluginSurfaceProps {
  readonly onOpenSettings: () => void;
  /** rendered as Paseo's sidebar: narrow, so rows drop their inline archive button */
  readonly sidebar?: boolean;
}

export function TreeSurface({ theme, layout, navigation, host, onOpenSettings, sidebar = false }: TreeSurfaceProps) {
  const paseo = usePaseo();
  const queryClient = useQueryClient();
  const settings = useSettings(treeSettings);
  const values = settings.status === "ready" ? settings.values : DEFAULT_TREE_SETTINGS;

  const [query, setQuery] = useState("");
  const [bucket, setBucket] = useState<Bucket | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [armedAgentId, setArmedAgentId] = useState<string | null>(null);
  const [sweepArmed, setSweepArmed] = useState(false);
  const [mergedArmed, setMergedArmed] = useState(false);
  // older sections start collapsed, so this holds the ones the user opened
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set<string>());
  const { data, error, isPending, isFetching, refetch } = useDirectory();
  const prBadges = usePrBadges(data?.workspaces);

  const entries = useMemo(() => data?.entries ?? [], [data]);
  const tree = useMemo(
    () =>
      buildTree(entries, {
        query,
        bucket,
        hideClosed: values.hideClosed,
        workspaces: data?.workspaces,
        projects: data?.projects,
        splitOlder: true,
        now: Date.now(),
      }),
    [entries, query, bucket, values.hideClosed, data],
  );
  // the sweep looks at every workspace, not only what the filter shows
  const merged = useMemo(() => {
    const everything = buildTree(entries, { workspaces: data?.workspaces, projects: data?.projects });
    const states = new Map([...prBadges].map(([workspaceId, badge]) => [workspaceId, badge.state] as const));
    return mergedWorkspaceIds(everything, states);
  }, [entries, data, prBadges]);
  const totals = useMemo(() => countByBucket(entries), [entries]);
  const now = Date.now();
  const sweepAgeDays = Number(values.sweepAgeDays);
  const sweepable = sweepableAgentIds(entries, { now, minAgeDays: sweepAgeDays });
  const compact = layout.compact;
  const openAgent = navigation?.openAgent;
  const onOpen = useMemo(
    () => (openAgent === undefined ? undefined : (agentId: string) => openAgent({ agentId })),
    [openAgent],
  );

  const archive = useMutation({
    async mutationFn(agentIds: readonly string[]) {
      for (const agentId of agentIds) await paseo.agents.ref(agentId).archive();
    },
    onSettled() {
      setArmedAgentId(null);
      setSweepArmed(false);
      void queryClient.invalidateQueries({ queryKey: ["agent-tree", "directory"] });
    },
  });

  const archiveWorkspaces = useMutation({
    async mutationFn(workspaceIds: readonly string[]) {
      for (const workspaceId of workspaceIds) await paseo.workspaces.ref(workspaceId).archive();
    },
    onSettled() {
      setMergedArmed(false);
      void queryClient.invalidateQueries({ queryKey: ["agent-tree", "directory"] });
    },
  });

  const pin = useMutation({
    mutationFn: ({ workspaceId, pinned }: { workspaceId: string; pinned: boolean }) =>
      paseo.workspaces.ref(workspaceId).setPinned(pinned),
    onSettled() {
      void queryClient.invalidateQueries({ queryKey: ["agent-tree", "directory"] });
    },
  });

  const rowOptions: RowOptions = {
    showModel: values.showModel,
    showLastError: values.showLastError,
    compact,
    dense: values.density === "compact",
    inlineArchive: !sidebar,
  };

  function onArchive(agentId: string) {
    if (armedAgentId === agentId) archive.mutate([agentId]);
    else setArmedAgentId(agentId);
  }

  const styles = useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      header: {
        padding: compact ? 12 : 16,
        gap: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      titleRow: { flexDirection: "row" as const, alignItems: "center" as const, gap: 12 },
      title: { flex: 1, fontSize: 12, color: theme.colors.foregroundMuted },
      search: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: compact ? 8 : 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      },
      input: { flex: 1, fontSize: 13, color: theme.colors.foreground, padding: 0 },
      chips: { flexDirection: "row" as const, gap: 8, alignItems: "center" as const, flexWrap: "wrap" as const },
      projectHeader: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingHorizontal: 12,
        paddingTop: 14,
        paddingBottom: 4,
      },
      projectName: { fontSize: 13, fontWeight: "600" as const, color: theme.colors.foreground },
      workspaceHeader: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingLeft: 18,
        paddingRight: 12,
        paddingVertical: 4,
      },
      workspaceName: { fontSize: 12, color: theme.colors.foregroundMuted },
      count: { fontSize: 11, color: theme.colors.foregroundMuted },
      empty: { padding: 24, gap: 6 },
      emptyTitle: { fontSize: 13, color: theme.colors.foreground },
      emptyHint: { fontSize: 12, color: theme.colors.foregroundMuted },
      danger: { fontSize: 12, color: theme.colors.statusDanger },
    }),
    [theme, compact],
  );

  function prBadge(badge: PrBadge | undefined) {
    if (badge === undefined) return null;
    const color =
      badge.state === "merged"
        ? theme.colors.statusSuccess
        : badge.state === "closed"
          ? theme.colors.statusDanger
          : badge.state === "open"
            ? theme.colors.accent
            : theme.colors.foregroundMuted;
    return (
      <Text style={{ fontSize: 11, color }} numberOfLines={1}>
        {badge.label}
      </Text>
    );
  }

  function diffStat(additions: number, deletions: number) {
    if (!values.showDiffStats || (additions === 0 && deletions === 0)) return null;
    return (
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Text style={{ fontSize: 11, color: theme.colors.statusSuccess }}>
          {`+${additions.toLocaleString()}`}
        </Text>
        <Text style={{ fontSize: 11, color: theme.colors.statusDanger }}>
          {`-${deletions.toLocaleString()}`}
        </Text>
      </View>
    );
  }

  function olderToggle(key: string, label: string, indent: number) {
    const open = expanded.has(key);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${open ? "Hide" : "Show"} ${label}`}
        onPress={() => setExpanded((keys) => toggle(keys, key))}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: indent, paddingVertical: compact ? 10 : 6 }}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} color={theme.colors.foregroundMuted} />
        <Text style={styles.count}>{label}</Text>
      </Pressable>
    );
  }

  function renderNodes(nodes: WorkspaceGroup["nodes"], workspaceKey: string) {
    return nodes.map((node) => (
      <AgentRow
        key={node.id}
        node={node}
        depth={1}
        theme={theme}
        options={rowOptions}
        now={now}
        workspaceKey={workspaceKey}
        collapsed={collapsed}
        armedAgentId={armedAgentId}
        onToggle={(agentId) => setCollapsed((keys) => toggle(keys, agentId))}
        onArchive={onArchive}
        onOpen={onOpen}
      />
    ));
  }

  function renderWorkspace(project: ProjectGroup, workspace: WorkspaceGroup) {
    const key = `${project.key}/${workspace.key}`;
    const workspaceCollapsed = collapsed.has(key);
    const olderKey = `older:${key}`;
    return (
      <View key={key}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${workspaceCollapsed ? "Expand" : "Collapse"} ${workspace.name}`}
            onPress={() => setCollapsed((keys) => toggle(keys, key))}
            style={[styles.workspaceHeader, { flex: 1, paddingVertical: compact ? 8 : 4 }]}
          >
            <Icon name={workspaceCollapsed ? "ChevronRight" : "ChevronDown"} size={12} color={theme.colors.foregroundMuted} />
            <Text style={[styles.workspaceName, { flexShrink: 1 }]} numberOfLines={1}>
              {workspace.name}
            </Text>
            {workspace.branch === null ? null : (
              <Text style={[styles.count, { flexShrink: 2 }]} numberOfLines={1}>
                {workspace.branch}
              </Text>
            )}
            {workspace.workspaceId === null ? null : prBadge(prBadges.get(workspace.workspaceId))}
            <View style={{ flex: 1 }} />
            {diffStat(workspace.additions, workspace.deletions)}
            <Text style={styles.count}>{workspace.count}</Text>
          </Pressable>
          {workspace.workspaceId === null ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={workspace.pinned ? `Unpin ${workspace.name}` : `Pin ${workspace.name}`}
              disabled={pin.isPending}
              onPress={() => pin.mutate({ workspaceId: workspace.workspaceId!, pinned: !workspace.pinned })}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={{ paddingHorizontal: 10, paddingVertical: compact ? 8 : 4 }}
            >
              <Icon name={workspace.pinned ? "PinOff" : "Pin"} size={12} color={workspace.pinned ? theme.colors.accent : theme.colors.border} />
            </Pressable>
          )}
        </View>
        {workspaceCollapsed ? null : renderNodes(workspace.nodes, workspace.key)}
        {workspaceCollapsed || workspace.older.length === 0 ? null : olderToggle(olderKey, `Older (${workspace.older.length})`, 36)}
        {!workspaceCollapsed && expanded.has(olderKey) ? renderNodes(workspace.older, workspace.key) : null}
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{`${totals.all} agents on ${host.label}`}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh agents"
            disabled={isFetching}
            onPress={() => void refetch()}
          >
            <Icon
              name="RefreshCw"
              size={14}
              color={isFetching ? theme.colors.border : theme.colors.foregroundMuted}
            />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Tree settings" onPress={onOpenSettings}>
            <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
        <View style={styles.search}>
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Filter by title, project, path, model"
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel="Filter agents"
            style={styles.input}
          />
          {query === "" ? null : (
            <Pressable accessibilityRole="button" accessibilityLabel="Clear filter" onPress={() => setQuery("")}>
              <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          )}
        </View>
        <View style={styles.chips}>
          {CHIPS.map((entry) => {
            const selected = bucket === entry.id;
            return (
              <Pressable
                key={entry.key}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={`${entry.label}, ${totals[entry.key]} agents`}
                onPress={() => setBucket(entry.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: selected ? theme.colors.accent : theme.colors.border,
                  backgroundColor: selected ? theme.colors.accent : "transparent",
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    color: selected ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                  }}
                >
                  {`${entry.label} ${totals[entry.key]}`}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {sweepable.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              sweepArmed
                ? `Confirm archiving ${sweepable.length} closed agents`
                : `Archive ${sweepable.length} agents closed for more than ${sweepAgeDays} days`
            }
            disabled={archive.isPending}
            onPress={() => {
              if (sweepArmed) archive.mutate(sweepable);
              else setSweepArmed(true);
            }}
            style={{
              alignSelf: "flex-start",
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.statusDanger,
            }}
          >
            <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>
              {sweepArmed
                ? `Confirm: archive ${sweepable.length}`
                : `Archive ${sweepable.length} closed over ${sweepAgeDays}d`}
            </Text>
          </Pressable>
        ) : null}
        {merged.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              mergedArmed
                ? `Confirm archiving ${merged.length} workspaces whose pull requests are merged or closed`
                : `Archive ${merged.length} workspaces whose pull requests are merged or closed`
            }
            disabled={archiveWorkspaces.isPending}
            onPress={() => {
              if (mergedArmed) archiveWorkspaces.mutate(merged);
              else setMergedArmed(true);
            }}
            style={{
              alignSelf: "flex-start",
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.statusSuccess,
            }}
          >
            <Text style={{ fontSize: 12, color: theme.colors.statusSuccess }}>
              {mergedArmed
                ? `Confirm: archive ${merged.length} workspaces`
                : `Archive ${merged.length} merged workspace${merged.length === 1 ? "" : "s"}`}
            </Text>
          </Pressable>
        ) : null}
        {archive.error !== null ? <Text style={styles.danger}>{archive.error.message}</Text> : null}
        {archiveWorkspaces.error !== null ? <Text style={styles.danger}>{archiveWorkspaces.error.message}</Text> : null}
        {onOpen === undefined ? (
          <Text style={styles.emptyHint}>This client cannot open agents from a plugin.</Text>
        ) : null}
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 24 }}>
        {error !== null ? (
          <View style={styles.empty}>
            <Text style={styles.danger}>{error instanceof Error ? error.message : String(error)}</Text>
          </View>
        ) : null}
        {error === null && tree.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{isPending ? "Loading agents" : "No agents match"}</Text>
            {isPending ? null : (
              <Text style={styles.emptyHint}>{`Clear the filter to see all ${totals.all}.`}</Text>
            )}
          </View>
        ) : null}

        {tree.map((project) => {
          const projectCollapsed = collapsed.has(project.key);
          return (
            <View key={project.key}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${projectCollapsed ? "Expand" : "Collapse"} ${project.name}`}
                onPress={() => setCollapsed((keys) => toggle(keys, project.key))}
                style={styles.projectHeader}
              >
                <Icon
                  name={projectCollapsed ? "ChevronRight" : "ChevronDown"}
                  size={14}
                  color={theme.colors.foregroundMuted}
                />
                <Text style={styles.projectName} numberOfLines={1}>
                  {project.name}
                </Text>
                <Text style={styles.count}>{project.count}</Text>
              </Pressable>
              {projectCollapsed ? null : project.workspaces.map((workspace) => renderWorkspace(project, workspace))}
              {projectCollapsed || project.olderWorkspaces.length === 0
                ? null
                : olderToggle(`older:${project.key}`, `Older workspaces (${project.olderWorkspaces.length})`, 18)}
              {!projectCollapsed && expanded.has(`older:${project.key}`)
                ? project.olderWorkspaces.map((workspace) => renderWorkspace(project, workspace))
                : null}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}
