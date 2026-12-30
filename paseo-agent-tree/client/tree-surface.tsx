import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { usePaseo, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { DEFAULT_TREE_SETTINGS, scaledSize, treeSettings } from "../shared/settings";
import { ALL, environmentEntries, environmentTabs } from "../shared/environments";
import type { OpenState } from "../shared/open-state";
import { listRenameSuggestions } from "../shared/rename-rpc";
import { archiveFailure, archiveRisks, buildTree, mergedWorkspaceIds, sweepableAgentIds, type Bucket } from "../shared/tree";
import { useAgentScope } from "./use-agent-scope";
import type { RowOptions } from "./agent-row";
import { BranchList, PrLabel } from "./branch-list";
import { Inbox } from "./inbox";
import { TreeToolbar } from "./tree-toolbar";
import { useDirectory } from "./use-directory";
import { useOpenState } from "./use-open-state";
import { usePrBadges } from "./use-pr-badges";

function toggle(keys: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

export interface TreeSurfaceProps extends PluginSurfaceProps {
  readonly onOpenSettings: () => void;
  readonly sidebar?: boolean;
  readonly initialBucket?: Bucket | undefined;
  readonly route?: { view: OpenState["view"]; select: (view: OpenState["view"]) => void };
}

export function TreeSurface({
  theme, layout, navigation, host, onOpenSettings, sidebar = false, route, initialBucket,
}: TreeSurfaceProps) {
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
  const suggestions = useMemo(() => new Map(renames.data?.map((suggestion) => [suggestion.agentId, suggestion])), [renames.data]);

  const [query, setQuery] = useState("");
  const [bucket, setBucket] = useState<Bucket | null>(initialBucket ?? null);
  const {
    collapsed,
    expanded,
    toggleCollapsed,
    toggleExpanded,
    setCollapsed,
    environment,
    setEnvironment,
    view: savedView,
    setView,
    inboxSubagents,
    setInboxSubagents,
  } = useOpenState();
  const [width, setWidth] = useState<number>();
  const [filteredFolds, setFilteredFolds] = useState<ReadonlySet<string>>(() => new Set());
  const filtered = query.trim() !== "" || bucket !== null;
  const folds = filtered ? filteredFolds : collapsed;
  const [armedAgentId, setArmedAgentId] = useState<string | null>(null);
  const [armedWorkspaceId, setArmedWorkspaceId] = useState<string | null>(null);
  const [sweepArmed, setSweepArmed] = useState(false);
  const [mergedArmed, setMergedArmed] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  // merged workspaces the user unticked in the clean-up list
  const [keptWorkspaces, setKeptWorkspaces] = useState<ReadonlySet<string>>(() => new Set<string>());
  const { data, error, isPending, isFetching, refetch } = useDirectory();
  const prBadges = usePrBadges(data?.workspaces);

  const view = route?.view ?? savedView;
  const mainOnly = view === "inbox" && !inboxSubagents;
  const { environments, activeEnvironment, ids, at, all, listed, visible, totals } = useAgentScope(data, environment, mainOnly);
  const tabs = useMemo(() => environmentTabs(environments, ids, listed), [environments, ids, listed]);
  // cleanup must still see running subagents, even when the Inbox hides them
  const entries = useMemo(
    () => (mainOnly ? environmentEntries(all, at, activeEnvironment) : visible),
    [mainOnly, all, at, activeEnvironment, visible],
  );
  const tree = useMemo(
    () =>
      buildTree(visible, {
        query,
        bucket,
        hideClosed: values.hideClosed,
        workspaces: data?.workspaces,
        projects: data?.projects,
        splitOlder: true,
        now: Date.now(),
      }),
    [visible, query, bucket, values.hideClosed, data],
  );
  // the sweep looks at every workspace of the environment, not only what the filter shows
  const merged = useMemo(() => {
    const everything = buildTree(entries, { workspaces: data?.workspaces, projects: data?.projects });
    const states = new Map([...prBadges].map(([workspaceId, badge]) => [workspaceId, badge.state] as const));
    return mergedWorkspaceIds(everything, states);
  }, [entries, data, prBadges]);
  const workspaceKeys = useMemo(
    () =>
      tree.flatMap((project) => {
        const workspaces = expanded.has(`older:${project.key}`)
          ? [...project.workspaces, ...project.olderWorkspaces]
          : project.workspaces;
        return workspaces.map((workspace) => `${project.key}/${workspace.key}`);
      }),
    [tree, expanded],
  );
  const allFolded = workspaceKeys.every((key) => folds.has(key));
  const now = Date.now();
  const sweepAgeDays = Number(values.sweepAgeDays);
  const sweepable = sweepableAgentIds(entries, { now, minAgeDays: sweepAgeDays });
  const compact = sidebar || layout.compact || (width !== undefined && width < (values.textSize === "large" ? 860 : 760));
  const openAgent = navigation?.openAgent;
  const onOpen = useMemo(() => (openAgent === undefined ? undefined : (agentId: string) => openAgent({ agentId })), [openAgent]);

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
      const results: { name: string; error: string | null }[] = [];
      for (const workspaceId of workspaceIds) {
        const { error } = await paseo.workspaces.ref(workspaceId).archive();
        results.push({ name: data?.workspaces.get(workspaceId)?.name ?? workspaceId, error });
      }
      const failure = archiveFailure(results);
      if (failure !== null) throw new Error(failure);
    },
    onSettled() {
      setArmedWorkspaceId(null);
      setMergedArmed(false);
      void queryClient.invalidateQueries({ queryKey: ["agent-tree", "directory"] });
    },
  });

  const armedWorkspace = armedWorkspaceId === null ? undefined : data?.workspaces.get(armedWorkspaceId);
  const armedRisks = armedWorkspace && data ? archiveRisks(data.entries, armedWorkspace) : [];

  const pin = useMutation({
    mutationFn: ({ workspaceId, pinned }: { workspaceId: string; pinned: boolean }) =>
      paseo.workspaces.ref(workspaceId).setPinned(pinned),
    onSettled() {
      void queryClient.invalidateQueries({ queryKey: ["agent-tree", "directory"] });
    },
  });

  const options: RowOptions = {
    theme,
    now,
    compact,
    touch: layout.compact || layout.platform !== "web",
    onOpen,
    armedAgentId,
    archiving: archive.isPending,
    onArchive: setArmedAgentId,
    confirmArchive: (id) => archive.mutate([id]),
    showModel: values.showModel,
    showLastError: values.showLastError,
    dense: values.density === "compact",
    textSize: values.textSize,
    renameSuggestions: values.suggestAgentRenames ? suggestions : undefined,
  };
  const shared = { options, badges: prBadges, showDiffStats: values.showDiffStats, tree };
  const size = (base: number) => scaledSize(base, values.textSize);
  const { colors } = theme;
  const styles = {
    count: { fontSize: size(12), color: colors.foregroundMuted },
    danger: { fontSize: size(13), color: colors.statusDanger },
    emptyHint: { fontSize: size(13), color: colors.foregroundMuted },
  };
  function resetActions() {
    setCleanupOpen(false);
    setArmedAgentId(null);
    setArmedWorkspaceId(null);
    setSweepArmed(false);
    setMergedArmed(false);
  }
  function toggleAll() {
    const keys = allFolded ? [...workspaceKeys, ...tree.map((project) => project.key)] : workspaceKeys;
    if (filtered)
      setFilteredFolds((prev) => {
        const next = new Set(prev);
        for (const key of keys) {
          if (allFolded) next.delete(key);
          else next.add(key);
        }
        return next;
      });
    else setCollapsed(keys, !allFolded);
  }
  const cleanCount = sweepable.length + merged.length;
  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ flex: 1, backgroundColor: colors.surface0, alignItems: "center" }}
    >
      <View style={{ width: "100%", flex: 1, maxWidth: view === "tree" ? 944 : 1152, paddingHorizontal: compact ? 12 : 32 }}>
        <TreeToolbar
          options={options}
          view={view}
          showSubagents={inboxSubagents}
          onShowSubagents={(show) => {
            resetActions();
            setInboxSubagents(show);
          }}
          host={host.label}
          totals={totals}
          onView={(next) => {
            resetActions();
            setView(next);
            if (next !== view) route?.select(next);
          }}
          query={query}
          onQuery={(next) => {
            setQuery(next);
            setFilteredFolds(new Set());
            setArmedAgentId(null);
          }}
          bucket={bucket}
          onBucket={(next) => {
            setBucket(next);
            setFilteredFolds(new Set());
            setArmedAgentId(null);
          }}
          environment={activeEnvironment}
          tabs={tabs}
          onEnvironment={(id) => {
            resetActions();
            setEnvironment(id);
            setFilteredFolds(new Set());
            setKeptWorkspaces(new Set());
          }}
          onRefresh={() => void refetch()}
          refreshing={isFetching}
          onSettings={onOpenSettings}
          collapse={view === "tree" && workspaceKeys.length ? { all: allFolded, toggle: toggleAll } : null}
        >
          {cleanCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: cleanupOpen }}
              accessibilityLabel={`Clean up: ${merged.length} merged workspaces, ${sweepable.length} agents closed over ${sweepAgeDays} days`}
              onPress={() => {
                setCleanupOpen((open) => !open);
                setSweepArmed(false);
                setMergedArmed(false);
              }}
              style={{
                minHeight: compact ? 44 : 36,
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
        </TreeToolbar>
        {cleanupOpen && cleanCount > 0 ? (
          <ScrollView style={{ maxHeight: "50%", flexGrow: 0 }} contentContainerStyle={{ gap: 12, paddingVertical: 12 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close clean up"
              onPress={resetActions}
              style={{ flexDirection: "row", alignItems: "center", minHeight: compact ? 44 : 34 }}
            >
              <Text style={{ flex: 1, fontSize: size(15), color: colors.foreground, fontWeight: "600" }}>Clean up</Text>
              <Icon name="X" size={16} color={colors.foregroundMuted} />
            </Pressable>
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
                      style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 32 }}
                    >
                      <Icon
                        name={kept ? "Square" : "SquareCheck"}
                        size={14}
                        color={kept ? theme.colors.foregroundMuted : theme.colors.statusSuccess}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: size(13),
                          color: kept ? theme.colors.foregroundMuted : theme.colors.foreground,
                        }}
                        numberOfLines={1}
                      >
                        {`${info?.projectName ?? ""} · ${info?.name ?? workspaceId}`}
                      </Text>
                      {prBadges.has(workspaceId) ? <PrLabel badge={prBadges.get(workspaceId)!} options={options} /> : null}
                    </Pressable>
                  );
                })}
                {selectedMerged.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      mergedArmed
                        ? `Confirm archiving ${selectedMerged.length} workspaces`
                        : `Archive ${selectedMerged.length} selected workspaces`
                    }
                    disabled={archiveWorkspaces.isPending}
                    onPress={() => {
                      if (mergedArmed) archiveWorkspaces.mutate(selectedMerged);
                      else setMergedArmed(true);
                    }}
                    style={{
                      alignSelf: "flex-start",
                      minHeight: compact ? 44 : 34,
                      justifyContent: "center",
                      paddingHorizontal: 10,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: colors.statusDanger,
                    }}
                  >
                    <Text style={styles.danger}>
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
                  accessibilityLabel={
                    sweepArmed
                      ? `Confirm archiving ${sweepable.length} closed agents`
                      : `Archive ${sweepable.length} closed agents`
                  }
                  disabled={archive.isPending}
                  onPress={() => {
                    if (sweepArmed) archive.mutate(sweepable);
                    else setSweepArmed(true);
                  }}
                  style={{
                    alignSelf: "flex-start",
                    minHeight: compact ? 44 : 34,
                    justifyContent: "center",
                    paddingHorizontal: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.statusDanger,
                  }}
                >
                  <Text style={{ fontSize: size(13), color: theme.colors.statusDanger }}>
                    {sweepArmed ? `Confirm: archive ${sweepable.length}` : `Archive ${sweepable.length} agents`}
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </ScrollView>
        ) : null}
        {archive.error ? <Text style={styles.danger}>{archive.error.message}</Text> : null}
        {archiveWorkspaces.error ? <Text style={styles.danger}>{archiveWorkspaces.error.message}</Text> : null}
        {pin.error ? <Text style={styles.danger}>{pin.error.message}</Text> : null}
        {!onOpen ? <Text style={styles.emptyHint}>This client cannot open agents from a plugin.</Text> : null}
        {error ? (
          <Pressable accessibilityRole="button" onPress={() => void refetch()} style={{ paddingVertical: 14 }}>
            <Text style={styles.danger}>{error.message}</Text>
            <Text style={styles.emptyHint}>Retry</Text>
          </Pressable>
        ) : null}
        {!error && tree.length === 0 ? (
          <View style={{ paddingVertical: 28, paddingHorizontal: 10, gap: 8 }}>
            <Text style={{ fontSize: size(16), fontWeight: "600", color: colors.foreground }}>
              {isPending
                ? "Loading agents…"
                : filtered
                  ? mainOnly
                    ? "No main chats match"
                    : "No agents match"
                  : "No agents to show"}
            </Text>
            {isPending ? null : filtered ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setQuery("");
                  setBucket(null);
                  setFilteredFolds(new Set());
                }}
                style={{ minHeight: 44, justifyContent: "center" }}
              >
                <Text style={styles.emptyHint}>Clear search and filters</Text>
              </Pressable>
            ) : (
              <Text style={styles.emptyHint}>
                {totals.closed > 0
                  ? "Choose Closed in the status filter to see closed agents."
                  : activeEnvironment !== ALL
                    ? "Choose another environment to see its agents."
                    : "Start an agent in a workspace to see it here."}
              </Text>
            )}
          </View>
        ) : null}
        {tree.length > 0 && data ? (
          view === "inbox" ? (
            <Inbox key={`${activeEnvironment}:${bucket}:${query}`} {...shared} filtered={filtered} directory={data} />
          ) : (
            <BranchList
              {...shared}
              collapsed={folds}
              expanded={expanded}
              onToggle={filtered ? (key) => setFilteredFolds((prev) => toggle(prev, key)) : toggleCollapsed}
              onOlder={toggleExpanded}
              pinning={pin.isPending}
              onPin={(workspaceId, pinned) => pin.mutate({ workspaceId, pinned })}
              armedWorkspaceId={armedWorkspaceId}
              archiveRisks={armedRisks}
              archivingWorkspace={archiveWorkspaces.isPending}
              onArchiveWorkspace={(workspaceId) => {
                archiveWorkspaces.reset();
                setArmedWorkspaceId(workspaceId);
              }}
              confirmArchiveWorkspace={(workspaceId) => archiveWorkspaces.mutate([workspaceId])}
            />
          )
        ) : null}
      </View>
    </View>
  );
}
