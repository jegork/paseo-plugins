import type { PluginHostProps, PluginScreenProps, PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/react-native";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { badgeFor, indexStatusesRpc, shortAge, startIndexJobRpc, type IndexStatuses, type WorkspaceIndex } from "../shared/index-status";

export const INDEX_SCREEN_ID = "index";

const QUERY_KEY = ["codegraph", "index-statuses"];
const IDLE_REFRESH_MS = 3 * 60_000;
const JOB_REFRESH_MS = 3_000;

function anyRunning(data: IndexStatuses | undefined): boolean {
  return data !== undefined && Object.values(data.workspaces).some((entry) => entry.job !== null && entry.job.finishedAt === null);
}

/** one query for every badge, card and screen on the host: the server caches per index root */
export function useIndexStatuses() {
  const list = useRpc(indexStatusesRpc);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => list({}),
    staleTime: 60_000,
    refetchInterval: (current) => (anyRunning(current.state.data) ? JOB_REFRESH_MS : IDLE_REFRESH_MS),
  });
  const refresh = useMutation({
    mutationFn: () => list({ force: true }),
    onSuccess: (data) => queryClient.setQueryData(QUERY_KEY, data),
  });
  return { query, refresh };
}

export function IndexBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { query } = useIndexStatuses();
  const entry = query.data?.workspaces[workspaceId];
  if (entry === undefined) return null;
  const badge = badgeFor(entry, Date.now());
  return <WorkspaceRowBadge icon={badge.icon} label={badge.label} tone={badge.tone} accessibilityLabel={badge.accessibilityLabel} />;
}

function useCardStyles(theme: PluginHostProps["theme"], compact: boolean) {
  return useMemo(
    () => ({
      card: { borderRadius: 10, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border, padding: compact ? 12 : 16, gap: 8 },
      heading: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      text: { color: theme.colors.foreground, fontSize: 13, lineHeight: 19 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      code: { color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12 },
      warning: { color: theme.colors.statusWarning, fontSize: 12, lineHeight: 17 },
      danger: { color: theme.colors.statusDanger, fontSize: 12, lineHeight: 17 },
      success: { color: theme.colors.statusSuccess, fontSize: 13, lineHeight: 19 },
      actions: { flexDirection: "row" as const, gap: 16, flexWrap: "wrap" as const, alignItems: "center" as const, paddingTop: 4 },
      primary: { color: theme.colors.accent, fontSize: 13, fontWeight: "600" as const },
      secondary: { color: theme.colors.foregroundMuted, fontSize: 13 },
    }),
    [theme, compact],
  );
}

const MCP_NOTE = "Agents in this project get the codegraph MCP server the next time their session opens (allow up to a minute).";

function Action({ label, onPress, primary, disabled, styles }: { label: string; onPress(): void; primary?: boolean; disabled?: boolean; styles: ReturnType<typeof useCardStyles> }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <Text style={primary ? styles.primary : styles.secondary}>{label}</Text>
    </Pressable>
  );
}

/**
 * The index state of one workspace and the one action that fits it: init when there is no index,
 * sync when it is stale or failed. Each action asks first and names the folder it runs on.
 */
export function IndexCard({ workspaceId, theme, compact, hideWhenFresh = false }: { workspaceId: string; theme: PluginHostProps["theme"]; compact: boolean; hideWhenFresh?: boolean }) {
  const styles = useCardStyles(theme, compact);
  const { query, refresh } = useIndexStatuses();
  const queryClient = useQueryClient();
  const start = useRpc(startIndexJobRpc);
  const [confirming, setConfirming] = useState(false);
  const job = useMutation({
    mutationFn: (kind: "init" | "sync") => start({ workspaceId, kind }),
    onSuccess: () => {
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const entry = query.data?.workspaces[workspaceId];

  if (query.isPending) return null;
  if (entry === undefined) {
    if (hideWhenFresh) return null;
    return (
      <View style={styles.card}>
        <Text style={styles.text}>This workspace is not in a git project, so CodeGraph does not index it from here.</Text>
      </View>
    );
  }
  const lastJob = entry.job;
  const justFinished = lastJob !== null && lastJob.finishedAt !== null && lastJob.exitCode === 0;
  if (hideWhenFresh && entry.state === "fresh" && !justFinished) return null;

  const kind = entry.indexRoot === null ? "init" : "sync";
  const age = shortAge(entry.lastIndexed, Date.now());
  const failure = job.data?.ok === false ? job.data.reason : job.error instanceof Error ? job.error.message : null;

  return (
    <View style={styles.card}>
      <Text style={styles.heading}>CodeGraph index</Text>
      {entry.state === "not-indexed" ? <Text style={styles.text}>This project has no CodeGraph index, so agents here get no codegraph tools.</Text> : null}
      {entry.state === "fresh" ? <Text style={styles.text}>{`Up to date${age ? `, last synced ${age === "now" ? "just now" : `${age} ago`}` : ""}.`}</Text> : null}
      {entry.state === "stale" ? <Text style={styles.text}>{`Stale${age ? `, last synced ${age} ago` : ""}.`}</Text> : null}
      {entry.state === "indexing" ? <Text style={styles.text}>{`Running codegraph ${lastJob?.kind ?? "index"} on ${entry.target}…`}</Text> : null}
      {entry.state === "error" ? <Text style={styles.danger}>{kind === "init" ? "Indexing failed." : "codegraph could not read this index."}</Text> : null}
      {entry.reasons.map((reason) => (
        <Text key={reason} style={entry.state === "error" ? styles.danger : styles.warning}>
          {reason}
        </Text>
      ))}
      {entry.indexRoot !== null ? <Text style={styles.muted}>{entry.servedFromMain ? `Served from the main checkout: ${entry.indexRoot}` : `Index: ${entry.indexRoot}`}</Text> : null}
      {entry.state === "indexing" && lastJob !== null ? (
        <>
          {lastJob.lastLine !== "" ? <Text style={styles.code}>{lastJob.lastLine}</Text> : null}
          <Text style={styles.muted}>{`Log: ${lastJob.logPath}`}</Text>
        </>
      ) : null}
      {justFinished && entry.state !== "indexing" ? (
        <Text style={styles.success}>{lastJob.kind === "init" ? `Indexed. ${MCP_NOTE}` : "Synced."}</Text>
      ) : null}

      {confirming ? (
        <>
          <Text style={styles.text}>
            {kind === "init" ? "Run codegraph init on this folder in the background?" : "Run codegraph sync on this index in the background?"}
          </Text>
          <Text style={styles.code}>{entry.target}</Text>
          <Text style={styles.muted}>
            {kind === "init"
              ? "A first index takes from seconds to several minutes on a large project. It writes .codegraph/ in that folder, and if codegraph cannot watch files there it also installs git hooks that re-sync after commit, pull and checkout."
              : "A sync re-reads only the files that changed since the last index."}
          </Text>
          {kind === "init" ? <Text style={styles.muted}>{MCP_NOTE}</Text> : null}
          <View style={styles.actions}>
            <Action label={job.isPending ? "Starting…" : kind === "init" ? "Index this folder" : "Sync index"} primary disabled={job.isPending} onPress={() => job.mutate(kind)} styles={styles} />
            <Action label="Cancel" onPress={() => setConfirming(false)} styles={styles} />
          </View>
        </>
      ) : (
        <View style={styles.actions}>
          {entry.state === "not-indexed" || (entry.state === "error" && kind === "init") ? (
            <Action label="Index this project with CodeGraph…" primary onPress={() => setConfirming(true)} styles={styles} />
          ) : null}
          {entry.state === "stale" || (entry.state === "error" && kind === "sync") ? <Action label="Sync index…" primary onPress={() => setConfirming(true)} styles={styles} /> : null}
          <Action label={refresh.isPending ? "Checking…" : "Check now"} disabled={refresh.isPending} onPress={() => refresh.mutate()} styles={styles} />
        </View>
      )}
      {failure !== null ? <Text style={styles.danger}>{failure}</Text> : null}
    </View>
  );
}

export function IndexScreen({ theme, layout, params }: PluginScreenProps) {
  const workspaceId = params.workspaceId;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 12 : 24, gap: 16, maxWidth: 720 }}>
      {workspaceId === undefined ? (
        <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>Open this from a workspace: ⌘K, then "Index this project with CodeGraph".</Text>
      ) : (
        <IndexCard workspaceId={workspaceId} theme={theme} compact={layout.compact} />
      )}
    </ScrollView>
  );
}
