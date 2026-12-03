import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { usePaseo, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { DEFAULT_TREE_SETTINGS, scaledSize, treeSettings } from "../shared/settings";
import { ALL, environmentEntries, environmentOf, environmentsSettings, environmentTabs, NO_ENVIRONMENTS, resolveEnvironment } from "../shared/environments";
import { listRenameSuggestions } from "../shared/rename-rpc";
import { buildTree, countByBucket, mergedWorkspaceIds, sweepableAgentIds, type Bucket, type ProjectGroup, type WorkspaceGroup } from "../shared/tree";
import { AgentRow, type RowOptions } from "./agent-row";
import { EnvironmentTabs } from "./environment-tabs";
import { useDirectory } from "./use-directory";
import { useOpenState } from "./use-open-state";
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
  const listRenames = useRpc(listRenameSuggestions);
  const renames = useQuery({
    queryKey: ["agent-tree", "rename-suggestions"],
    queryFn: () => listRenames({}),
    enabled: values.suggestAgentRenames,
    refetchInterval: 4000,
  });
  const suggestions = useMemo(
    () => new Map(renames.data?.map((suggestion) => [suggestion.agentId, suggestion])),
    [renames.data],
  );

  const [query, setQuery] = useState("");
  const [bucket, setBucket] = useState<Bucket | null>(null);
  const { collapsed, expanded, toggleCollapsed, toggleExpanded, environment, setEnvironment } = useOpenState();
  const [armedAgentId, setArmedAgentId] = useState<string | null>(null);
  const [sweepArmed, setSweepArmed] = useState(false);
  const [mergedArmed, setMergedArmed] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  // merged workspaces the user unticked in the clean-up list
  const [keptWorkspaces, setKeptWorkspaces] = useState<ReadonlySet<string>>(() => new Set<string>());
  const { data, error, isPending, isFetching, refetch } = useDirectory();
  const prBadges = usePrBadges(data?.workspaces);

  const environmentSettings = useSettings(environmentsSettings);
  const environments = environmentSettings.status === "ready" ? environmentSettings.values : NO_ENVIRONMENTS;
  const activeEnvironment = resolveEnvironment(environments, environment);
  const allEntries = useMemo(() => data?.entries ?? [], [data]);
  const tabs = useMemo(() => environmentTabs(environments, data?.projectIds ?? new Map(), allEntries), [environments, data, allEntries]);
  const entries = useMemo(
    () => environmentEntries(allEntries, (key) => environmentOf(environments, data?.projectIds ?? new Map(), key), activeEnvironment),
    [allEntries, environments, data, activeEnvironment],
  );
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
  // the sweep looks at every workspace of the environment, not only what the filter shows
  const merged = useMemo(() => {
    const everything = buildTree(entries, { workspaces: data?.workspaces, projects: data?.projects });
    const states = new Map([...prBadges].map(([workspaceId, badge]) => [workspaceId, badge.state] as const));
    return mergedWorkspaceIds(everything, states);
  }, [entries, data, prBadges]);
  const totals = useMemo(() => countByBucket(entries), [entries]);
  const chip = CHIPS.find((entry) => entry.id === bucket) ?? CHIPS[0]!;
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

  const selectedMerged = merged.filter((workspaceId) => !keptWorkspaces.has(workspaceId));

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
    textSize: values.textSize,
    inlineArchive: !sidebar,
  };

  function onArchive(agentId: string) {
    if (armedAgentId === agentId) archive.mutate([agentId]);
    else setArmedAgentId(agentId);
  }

  const size = (base: number) => scaledSize(base, values.textSize);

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
      title: { flex: 1, fontSize: size(13), color: theme.colors.foregroundMuted },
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
      input: { flex: 1, fontSize: size(14), color: theme.colors.foreground, padding: 0 },
      projectHeader: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: 12,
        paddingTop: 20,
        paddingBottom: 6,
      },
      projectName: {
        fontSize: size(12),
        fontWeight: "600" as const,
        letterSpacing: 0.8,
        textTransform: "uppercase" as const,
        color: theme.colors.foregroundMuted,
      },
      projectRule: { flex: 1, height: 1, backgroundColor: theme.colors.border },
      workspaceHeader: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 8,
        paddingLeft: 14,
        paddingRight: 4,
        paddingTop: compact ? 12 : 10,
        paddingBottom: compact ? 8 : 6,
      },
      workspaceName: { flex: 1, fontSize: size(15), fontWeight: "600" as const, color: theme.colors.foreground },
      workspaceMeta: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, columnGap: 8, rowGap: 4 },
      branch: { flexShrink: 1, fontSize: size(12), fontFamily: "monospace", color: theme.colors.foregroundMuted },
      countBadge: {
        minWidth: 22,
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 11,
        alignItems: "center" as const,
        backgroundColor: theme.colors.surface2,
      },
      guide: { marginLeft: 20, borderLeftWidth: 1, borderLeftColor: theme.colors.border },
      count: { fontSize: size(12), color: theme.colors.foregroundMuted },
      empty: { padding: 24, gap: 6 },
      emptyTitle: { fontSize: size(14), color: theme.colors.foreground },
      emptyHint: { fontSize: size(13), color: theme.colors.foregroundMuted },
      danger: { fontSize: size(13), color: theme.colors.statusDanger },
    }),
    [theme, compact, values.textSize],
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
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: color,
        }}
      >
        <Icon name={badge.state === "merged" ? "GitMerge" : "GitPullRequest"} size={size(11)} color={color} />
        <Text style={{ fontSize: size(12), color }} numberOfLines={1}>
          {badge.label}
        </Text>
      </View>
    );
  }

  function diffStat(additions: number, deletions: number) {
    if (!values.showDiffStats || (additions === 0 && deletions === 0)) return null;
    return (
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Text style={{ fontSize: size(12), color: theme.colors.statusSuccess }}>
          {`+${additions.toLocaleString()}`}
        </Text>
        <Text style={{ fontSize: size(12), color: theme.colors.statusDanger }}>
          {`-${deletions.toLocaleString()}`}
        </Text>
      </View>
    );
  }

  /** a quiet "+N older" link at the end of a workspace's agents */
  function olderLink(key: string, count: number) {
    const open = expanded.has(key);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${open ? "Hide" : "Show"} ${count} older agent${count === 1 ? "" : "s"}`}
        onPress={() => toggleExpanded(key)}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        style={{ alignSelf: "flex-start", paddingLeft: 26, paddingVertical: compact ? 10 : 6 }}
      >
        <Text style={styles.count}>{open ? "Hide older" : `+${count} older`}</Text>
      </Pressable>
    );
  }

  function olderToggle(key: string, label: string, indent: number) {
    const open = expanded.has(key);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${open ? "Hide" : "Show"} ${label}`}
        onPress={() => toggleExpanded(key)}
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
        depth={0}
        theme={theme}
        options={rowOptions}
        now={now}
        workspaceKey={workspaceKey}
        collapsed={collapsed}
        armedAgentId={armedAgentId}
        onToggle={toggleCollapsed}
        onArchive={onArchive}
        onOpen={onOpen}
        renameSuggestions={values.suggestAgentRenames ? suggestions : undefined}
      />
    ));
  }

  function renderWorkspace(project: ProjectGroup, workspace: WorkspaceGroup) {
    const key = `${project.key}/${workspace.key}`;
    const workspaceCollapsed = collapsed.has(key);
    const olderKey = `older:${key}`;
    const badge = workspace.workspaceId === null ? undefined : prBadges.get(workspace.workspaceId);
    const diff = diffStat(workspace.additions, workspace.deletions);
    const hasMeta = workspace.branch !== null || badge !== undefined || diff !== null;
    return (
      <View key={key}>
        <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${workspaceCollapsed ? "Expand" : "Collapse"} ${workspace.name}`}
            onPress={() => toggleCollapsed(key)}
            style={[styles.workspaceHeader, { flex: 1 }]}
          >
            <View style={{ paddingTop: Math.max(0, (size(15) * 1.3 - 12) / 2) }}>
              <Icon name={workspaceCollapsed ? "ChevronRight" : "ChevronDown"} size={12} color={theme.colors.foregroundMuted} />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                <Text style={styles.workspaceName} numberOfLines={2}>
                  {workspace.name}
                </Text>
                <View style={styles.countBadge} accessibilityLabel={`${workspace.count} agents`}>
                  <Text style={styles.count}>{workspace.count}</Text>
                </View>
              </View>
              {hasMeta ? (
                <View style={styles.workspaceMeta}>
                  {workspace.branch === null ? null : (
                    <Text style={styles.branch} numberOfLines={1}>
                      {workspace.branch}
                    </Text>
                  )}
                  {prBadge(badge)}
                  {diff}
                </View>
              ) : null}
            </View>
          </Pressable>
          {workspace.workspaceId === null ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={workspace.pinned ? `Unpin ${workspace.name}` : `Pin ${workspace.name}`}
              disabled={pin.isPending}
              onPress={() => pin.mutate({ workspaceId: workspace.workspaceId!, pinned: !workspace.pinned })}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={{ paddingHorizontal: 10, paddingTop: compact ? 14 : 12 }}
            >
              <Icon name="Pin" size={14} color={workspace.pinned ? theme.colors.accent : theme.colors.border} />
            </Pressable>
          )}
        </View>
        {workspaceCollapsed ? null : (
          <View style={styles.guide}>
            {renderNodes(workspace.nodes, workspace.key)}
            {expanded.has(olderKey) ? renderNodes(workspace.older, workspace.key) : null}
            {workspace.older.length === 0 ? null : olderLink(olderKey, workspace.older.length)}
          </View>
        )}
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
        <EnvironmentTabs
          tabs={tabs}
          active={activeEnvironment}
          theme={theme}
          fontSize={size(13)}
          compact={compact}
          onSelect={(id) => {
            setEnvironment(id);
            // an armed confirmation counted the agents of the tab being left
            setArmedAgentId(null);
            setSweepArmed(false);
            setMergedArmed(false);
          }}
        />
        <View style={{ flexDirection: "row", gap: 8, alignItems: "stretch" }}>
        <View style={[styles.search, { flex: 1 }]}>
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
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: filterOpen }}
            accessibilityLabel={`Show: ${chip.label}, ${totals[chip.key]} agents`}
            onPress={() => setFilterOpen((open) => !open)}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: bucket === null ? theme.colors.border : theme.colors.accent,
            }}
          >
            <Text style={{ fontSize: size(13), color: bucket === null ? theme.colors.foregroundMuted : theme.colors.accent }}>
              {`${chip.label} ${totals[chip.key]}`}
            </Text>
            <Icon name={filterOpen ? "ChevronUp" : "ChevronDown"} size={12} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
        {filterOpen ? (
          <View style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, overflow: "hidden" }}>
            {CHIPS.map((entry) => {
              const selected = bucket === entry.id;
              return (
                <Pressable
                  key={entry.key}
                  accessibilityRole="menuitem"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${entry.label}, ${totals[entry.key]} agents`}
                  onPress={() => {
                    setBucket(entry.id);
                    setFilterOpen(false);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 12,
                    paddingVertical: compact ? 11 : 8,
                    backgroundColor: selected ? theme.colors.surface2 : "transparent",
                  }}
                >
                  <Text style={{ flex: 1, fontSize: size(14), color: theme.colors.foreground }}>{entry.label}</Text>
                  <Text
                    style={{
                      fontSize: size(13),
                      color: entry.key === "attention" && totals.attention > 0 ? theme.colors.statusWarning : theme.colors.foregroundMuted,
                    }}
                  >
                    {totals[entry.key]}
                  </Text>
                  <Icon name="Check" size={13} color={selected ? theme.colors.accent : "transparent"} />
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {sweepable.length + merged.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: cleanupOpen }}
            accessibilityLabel={`Clean up: ${merged.length} merged workspaces, ${sweepable.length} agents closed over ${sweepAgeDays} days`}
            onPress={() => {
              setCleanupOpen((open) => !open);
              setSweepArmed(false);
              setMergedArmed(false);
            }}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={{
              alignSelf: "flex-start",
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Icon name="Archive" size={13} color={theme.colors.foregroundMuted} />
            <Text style={{ fontSize: size(13), color: theme.colors.foregroundMuted }}>
              {`Clean up ${sweepable.length + merged.length}`}
            </Text>
            <Icon name={cleanupOpen ? "ChevronUp" : "ChevronDown"} size={12} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
        {cleanupOpen && merged.length > 0 ? (
          <View style={{ gap: 6 }}>
            <Text style={styles.count}>{`Merged or closed PR, nothing running (${merged.length})`}</Text>
            {merged.map((workspaceId) => {
              const info = data?.workspaces.get(workspaceId);
              const kept = keptWorkspaces.has(workspaceId);
              return (
                <Pressable
                  key={workspaceId}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: !kept }}
                  accessibilityLabel={`${kept ? "Include" : "Leave out"} ${info?.name ?? workspaceId}`}
                  onPress={() => {
                    setMergedArmed(false);
                    setKeptWorkspaces((ids) => toggle(ids, workspaceId));
                  }}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: compact ? 6 : 3 }}
                >
                  <Icon name={kept ? "Square" : "SquareCheck"} size={14} color={kept ? theme.colors.foregroundMuted : theme.colors.statusSuccess} />
                  <Text style={{ flex: 1, fontSize: size(13), color: kept ? theme.colors.foregroundMuted : theme.colors.foreground }} numberOfLines={1}>
                    {`${info?.projectName ?? ""} · ${info?.name ?? workspaceId}`}
                  </Text>
                  {prBadge(prBadges.get(workspaceId))}
                </Pressable>
              );
            })}
            {selectedMerged.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={mergedArmed ? `Confirm archiving ${selectedMerged.length} workspaces` : `Archive ${selectedMerged.length} selected workspaces`}
                disabled={archiveWorkspaces.isPending}
                onPress={() => {
                  if (mergedArmed) archiveWorkspaces.mutate(selectedMerged);
                  else setMergedArmed(true);
                }}
                style={{ alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.statusSuccess }}
              >
                <Text style={{ fontSize: size(13), color: theme.colors.statusSuccess }}>
                  {mergedArmed ? `Confirm: archive ${selectedMerged.length}` : `Archive ${selectedMerged.length} selected`}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {cleanupOpen && sweepable.length > 0 ? (
          <View style={{ gap: 6 }}>
            <Text style={styles.count}>{`Agents closed for over ${sweepAgeDays} days (${sweepable.length})`}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={sweepArmed ? `Confirm archiving ${sweepable.length} closed agents` : `Archive ${sweepable.length} closed agents`}
              disabled={archive.isPending}
              onPress={() => {
                if (sweepArmed) archive.mutate(sweepable);
                else setSweepArmed(true);
              }}
              style={{ alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.statusDanger }}
            >
              <Text style={{ fontSize: size(13), color: theme.colors.statusDanger }}>
                {sweepArmed ? `Confirm: archive ${sweepable.length}` : `Archive ${sweepable.length} agents`}
              </Text>
            </Pressable>
          </View>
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
              <Text style={styles.emptyHint}>
                {activeEnvironment !== ALL && totals.all === 0 ? "No agents in this environment." : `Clear the filter to see all ${totals.all}.`}
              </Text>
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
                onPress={() => toggleCollapsed(project.key)}
                style={styles.projectHeader}
              >
                <Icon
                  name={projectCollapsed ? "ChevronRight" : "ChevronDown"}
                  size={12}
                  color={theme.colors.foregroundMuted}
                />
                <Text style={[styles.projectName, { flexShrink: 1 }]} numberOfLines={1}>
                  {project.name}
                </Text>
                <Text style={styles.count}>{project.count}</Text>
                <View style={styles.projectRule} />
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
