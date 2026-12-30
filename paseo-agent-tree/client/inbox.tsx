import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { groupInbox, type InboxItem } from "../shared/inbox";
import { scaledSize } from "../shared/settings";
import { BUCKETS, displayTitle, modelLabel, type Bucket, type ProjectGroup, type TreeNode } from "../shared/tree";
import { AgentActions, AgentFlags, agentState } from "./agent-row";
import { WorkspaceMeta, type WorkspaceOptions } from "./branch-list";
import type { Directory } from "./use-directory";
import { workspaceContext } from "./workspace-context";

interface InboxProps extends WorkspaceOptions {
  tree: readonly ProjectGroup[];
  directory: Directory;
  filtered: boolean;
}

const headings = { attention: "Needs you", running: "Running", idle: "Idle", closed: "Closed" };
const line = { flexDirection: "row", alignItems: "center", gap: 8 } as const;

function contextOf(item: InboxItem, directory: Directory) {
  const { agent } = item.node;
  if ((agent.workspaceId ?? agent.cwd) === item.workspace.key) return { project: item.project.name, workspace: item.workspace };
  return workspaceContext(item.node, directory);
}

function Inspector(props: InboxProps & { item: InboxItem; onClose: () => void }) {
  const { item, options, directory } = props;
  const { node } = item;
  const { agent } = node;
  const { theme, textSize, compact, onOpen } = options;
  const { colors } = theme;
  const size = (n: number) => scaledSize(n, textSize);
  const muted = { fontSize: size(13), color: colors.foregroundMuted };
  const section = { gap: 10, paddingVertical: 20, borderTopWidth: 1, borderColor: colors.border };
  const { marker, label, color, age } = agentState(agent, options);
  const { project, workspace } = contextOf(item, directory);
  const chain: TreeNode[] = [];
  for (let cursor = item.parent; cursor; cursor = cursor.parent) chain.push(cursor.node);
  chain.reverse();
  const title = displayTitle(agent);
  function link(relative: TreeNode) {
    return (
      <Pressable
        key={relative.id}
        accessibilityRole="button"
        accessibilityLabel={`Open agent ${displayTitle(relative.agent)}`}
        disabled={!onOpen}
        onPress={() => onOpen?.(relative.id)}
        style={{ ...line, minHeight: compact ? 44 : 34 }}
      >
        <Text style={{ ...muted, flex: 1 }}>{displayTitle(relative.agent)}</Text>
        <Icon name="ArrowUpRight" size={15} color={colors.foregroundMuted} />
      </Pressable>
    );
  }
  return (
    <ScrollView key={node.id} style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 18 : 24, gap: 12 }}>
      <View style={line}>
        {marker}
        <Text style={{ ...muted, color, flex: 1 }}>{label}</Text>
        <Text style={muted}>{age}</Text>
        {compact ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to Inbox"
            onPress={props.onClose}
            style={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}
          >
            <Icon name="X" color={colors.foreground} size={19} />
          </Pressable>
        ) : null}
      </View>
      <Text
        accessibilityRole="header"
        style={{ color: colors.foreground, fontWeight: "600", fontSize: size(18), letterSpacing: -0.3 }}
      >
        {title}
      </Text>
      <Text style={muted}>{options.showModel ? `${modelLabel(agent)} · ${project}` : project}</Text>
      {options.showLastError && agent.status === "error" && agent.lastError ? (
        <Text style={{ ...muted, color: colors.statusDanger }}>{agent.lastError}</Text>
      ) : null}
      <View style={{ ...line, marginVertical: 8, flexWrap: "wrap" }}>
        <Pressable
          accessibilityRole="button"
          disabled={!onOpen}
          onPress={() => onOpen?.(node.id)}
          style={({ pressed }) => ({
            ...line,
            backgroundColor: colors.accent,
            opacity: pressed || !onOpen ? 0.65 : 1,
            paddingHorizontal: 15,
            minHeight: compact ? 44 : 38,
            borderRadius: 8,
          })}
        >
          <Text style={{ color: colors.accentForeground, fontSize: size(14), fontWeight: "600" }}>Open agent</Text>
          <Icon name="ArrowUpRight" size={16} color={colors.accentForeground} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Archive ${title}`}
          onPress={() => options.onArchive(node.id)}
          style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="Archive" size={16} color={colors.foregroundMuted} />
        </Pressable>
      </View>
      <AgentActions node={node} options={options} indent={0} />
      <View style={section}>
        <Text style={{ fontSize: size(14), color: colors.foreground, fontWeight: "600" }}>{workspace.name}</Text>
        <WorkspaceMeta {...props} workspace={workspace} />
      </View>
      <View style={section}>
        <Text style={{ fontSize: size(14), color: colors.foreground, fontWeight: "600" }}>Lineage</Text>
        {chain.map(link)}
        <View style={line}>
          {chain.length > 0 ? <Icon name="CornerDownRight" size={16} color={colors.statusSuccess} /> : null}
          <Text style={{ flex: 1, color: colors.foreground, fontSize: size(13), fontWeight: "500" }}>{title}</Text>
        </View>
        {node.children.length > 0 ? <Text style={muted}>Subagents</Text> : null}
        {node.children.map(link)}
      </View>
    </ScrollView>
  );
}

export function Inbox(props: InboxProps) {
  const { tree, options, filtered, directory } = props;
  const { compact, theme, textSize, onOpen, dense } = options;
  const { colors } = theme;
  const size = (n: number) => scaledSize(n, textSize);
  const muted = { fontSize: size(12), color: colors.foregroundMuted };
  const groups = useMemo(() => groupInbox(tree), [tree]);
  const [selected, setSelected] = useState<string | null>(null);
  const [folded, setFolded] = useState<Partial<Record<Bucket, boolean>>>({});
  const isFolded = (bucket: Bucket) => folded[bucket] ?? (bucket === "closed" && !filtered);
  let current: InboxItem | undefined;
  let first: InboxItem | undefined;
  for (const bucket of BUCKETS) {
    if (isFolded(bucket)) continue;
    first ??= groups[bucket][0];
    if (selected !== null) current ??= groups[bucket].find((item) => item.node.id === selected);
  }
  if (!compact) current ??= first;
  function row(item: InboxItem) {
    const { node } = item;
    const { agent } = node;
    const { marker, label, age, attention, color } = agentState(agent, options);
    const { workspace } = contextOf(item, directory);
    const title = displayTitle(agent);
    const active = current === item;
    const error = options.showLastError && agent.status === "error" ? agent.lastError : null;
    return (
      <View
        key={node.id}
        style={{
          ...line,
          gap: 2,
          borderRadius: active ? 9 : 0,
          borderBottomWidth: active || attention ? 0 : 1,
          borderColor: colors.border,
          backgroundColor: active ? colors.surface2 : "transparent",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open agent ${title}, ${workspace.name}, ${label}, ${age}`}
          disabled={!onOpen}
          onPress={() => onOpen?.(node.id)}
          onLongPress={() => {
            setSelected(node.id);
            options.onArchive(node.id);
          }}
          style={({ pressed }) => ({
            ...line,
            flex: 1,
            alignItems: "flex-start",
            minHeight: 44,
            paddingHorizontal: compact ? 4 : 9,
            paddingVertical: dense ? 6 : 9,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          {marker}
          <View style={{ flex: 1, gap: 4 }}>
            <View style={line}>
              {attention ? (
                <Text style={{ ...muted, color, fontWeight: "500", maxWidth: "50%" }} numberOfLines={2}>
                  {label}
                </Text>
              ) : null}
              <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>
                {workspace.name}
              </Text>
              <AgentFlags node={node} options={options} />
              <Text style={muted}>{age}</Text>
            </View>
            <Text
              numberOfLines={3}
              style={{
                fontSize: size(13),
                color: colors.foreground,
                fontWeight: attention || node.openTab ? "500" : "400",
              }}
            >
              {title}
            </Text>
            {error ? (
              <Text style={{ ...muted, fontSize: size(13) }} numberOfLines={2}>
                {error}
              </Text>
            ) : null}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: active }}
          accessibilityLabel={`View context for ${title}`}
          onPress={() => {
            options.onArchive(null);
            setSelected(node.id);
          }}
          style={{ width: compact ? 44 : 36, minHeight: 44, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="PanelRightOpen" size={17} color={active ? colors.statusSuccess : colors.foregroundMuted} />
        </Pressable>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, flexDirection: "row" }}>
      <ScrollView
        style={{ flex: 1, display: compact && current ? "none" : "flex" }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingVertical: 10, paddingRight: compact ? 0 : 24, gap: 18 }}
      >
        {BUCKETS.map((bucket) => {
          const items = groups[bucket];
          if (!items.length) return null;
          const closed = isFolded(bucket);
          return (
            <View key={bucket}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !closed }}
                onPress={() => setFolded({ ...folded, [bucket]: !closed })}
                style={{
                  ...line,
                  minHeight: compact ? 44 : 38,
                  borderBottomWidth: 1,
                  borderColor: colors.border,
                  paddingHorizontal: 5,
                  marginBottom: 4,
                }}
              >
                <Text
                  style={{
                    color: bucket === "attention" ? colors.foreground : colors.foregroundMuted,
                    fontSize: size(14),
                    fontWeight: "600",
                  }}
                >
                  {headings[bucket]}
                </Text>
                <Text
                  style={{ ...muted, flex: 1, color: bucket === "attention" ? colors.statusWarning : colors.foregroundMuted }}
                >
                  {items.length}
                </Text>
                <Icon name={closed ? "ChevronRight" : "ChevronDown"} size={15} color={colors.foregroundMuted} />
              </Pressable>
              {closed ? null : items.map(row)}
            </View>
          );
        })}
      </ScrollView>
      {current ? (
        <View style={{ width: compact ? "100%" : "37%", backgroundColor: colors.surface1 }}>
          <Inspector
            {...props}
            item={current}
            onClose={() => {
              options.onArchive(null);
              setSelected(null);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
