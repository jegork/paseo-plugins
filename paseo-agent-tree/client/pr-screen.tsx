import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { prBadgeLabel } from "../shared/pr";
import { resolvePrAgents } from "../shared/pr-rpc";
import { agentTitle, relativeTime } from "../shared/tree";

export const PR_SCREEN_ID = "pr";

export function PrScreen({ theme, layout, navigation, params }: PluginScreenProps) {
  const resolve = useRpc(resolvePrAgents);
  const [text, setText] = useState("");
  const openAgent = navigation?.openAgent;
  const workspaceId = params.workspaceId;

  const lookup = useMutation({
    mutationFn: (input: string) => resolve({ text: input, workspaceId }),
    onSuccess(result) {
      const only = result.ok && result.agents.length === 1 ? result.agents[0] : undefined;
      if (only !== undefined) openAgent?.({ agentId: only.agentId });
    },
  });

  const compact = layout.compact;
  const styles = useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      body: { padding: compact ? 16 : 24, gap: 14 },
      hint: { fontSize: 12, color: theme.colors.foregroundMuted },
      inputRow: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      input: {
        flex: 1,
        fontSize: 13,
        color: theme.colors.foreground,
        paddingHorizontal: 10,
        paddingVertical: compact ? 10 : 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      },
      button: { paddingHorizontal: 14, paddingVertical: compact ? 10 : 8, borderRadius: 8, backgroundColor: theme.colors.accent },
      buttonText: { fontSize: 13, color: theme.colors.accentForeground },
      title: { fontSize: 14, fontWeight: "600" as const, color: theme.colors.foreground },
      meta: { fontSize: 11, color: theme.colors.foregroundMuted },
      danger: { fontSize: 12, color: theme.colors.statusDanger },
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      rowTitle: { fontSize: 13, color: theme.colors.foreground },
    }),
    [theme, compact],
  );

  function submit() {
    if (text.trim() !== "" && !lookup.isPending) lookup.mutate(text);
  }

  const result = lookup.data;
  const now = Date.now();

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.hint}>
          {workspaceId === undefined
            ? "Paste a GitHub or Azure DevOps pull request URL."
            : "Paste a GitHub or Azure DevOps pull request URL, or #123 / !123 for this workspace's repo."}
        </Text>
        <View style={styles.inputRow}>
          <TextInput
            value={text}
            onChangeText={setText}
            onSubmitEditing={submit}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="https://github.com/owner/repo/pull/123"
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel="Pull request URL or number"
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Find the agent for this pull request"
            disabled={lookup.isPending}
            onPress={submit}
            style={[styles.button, { opacity: lookup.isPending ? 0.6 : 1 }]}
          >
            <Text style={styles.buttonText}>{lookup.isPending ? "Looking up" : "Find"}</Text>
          </Pressable>
        </View>
        {openAgent === undefined ? <Text style={styles.danger}>This client cannot open agents from a plugin.</Text> : null}
        {lookup.error !== null ? (
          <Text style={styles.danger}>{lookup.error instanceof Error ? lookup.error.message : String(lookup.error)}</Text>
        ) : null}
        {result !== undefined && !result.ok ? <Text style={styles.danger}>{result.error}</Text> : null}
        {result !== undefined && result.ok ? (
          <View style={{ gap: 8 }}>
            <Text style={styles.title} numberOfLines={2}>
              {result.pr.title === "" ? result.pr.repo : result.pr.title}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {`${prBadgeLabel(result.pr.forge, result.pr.number, result.pr.state)} · ${result.pr.repo} · ${result.pr.branch}`}
            </Text>
            {result.agents.length === 0 ? (
              <Text style={styles.hint}>{`No agent found for branch ${result.pr.branch}.`}</Text>
            ) : null}
            {result.agents.length === 1 ? (
              <Text style={styles.hint}>{result.matchedBy === "branch" ? "Opened the agent that worked on this branch." : "Opened the agent whose recent activity names this branch."}</Text>
            ) : null}
            {result.agents.length > 1 ? (
              <Text style={styles.hint}>{result.matchedBy === "branch" ? `${result.agents.length} agents worked on this branch, most recent first.` : `${result.agents.length} agents' recent activity names this branch, most recent first.`}</Text>
            ) : null}
            {result.agents.map((match) => {
              const age = relativeTime(match.updatedAt, now);
              return (
                <Pressable
                  key={match.agentId}
                  accessibilityRole="button"
                  accessibilityLabel={`Open agent ${agentTitle({ id: match.agentId, title: match.title })}`}
                  disabled={openAgent === undefined}
                  onPress={() => openAgent?.({ agentId: match.agentId })}
                  style={styles.row}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {agentTitle({ id: match.agentId, title: match.title })}
                    </Text>
                    <Text style={styles.meta} numberOfLines={1}>
                      {[match.projectName, match.workspaceName, match.archived ? "archived" : match.status, age]
                        .filter((part) => part !== "")
                        .join(" · ")}
                    </Text>
                  </View>
                  <Icon name="ArrowUpRight" size={13} color={theme.colors.foregroundMuted} />
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
