import { useSettings, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { DEFAULT_TREE_SETTINGS, scaledSize, treeSettings } from "../shared/settings";
import { BUCKETS, type Bucket } from "../shared/tree";
import { useAgentScope } from "./use-agent-scope";
import { useDirectory } from "./use-directory";
import { useOpenState } from "./use-open-state";

const labels = { attention: "Needs you", running: "Running", idle: "Idle", closed: "Closed" };
const row = { flexDirection: "row", alignItems: "center" } as const;

export function InboxSummary({ theme, layout, openScreen }: PluginSidebarItemProps) {
  const { colors } = theme;
  const settings = useSettings(treeSettings);
  const { textSize } = settings.status === "ready" ? settings.values : DEFAULT_TREE_SETTINGS;
  const size = (base: number) => scaledSize(base, textSize);
  const state = useOpenState();
  const { data, error, isPending } = useDirectory();
  const { totals, loading } = useAgentScope(data, state.environment, !state.inboxSubagents);
  const touch = layout.compact || layout.platform !== "web";
  const expanded = state.summaryExpanded ?? !touch;
  const [narrow, setNarrow] = useState(false);
  const target = touch ? 44 : 32;
  const button = { ...row, justifyContent: "center", minHeight: target, borderRadius: 7 } as const;
  const iconButton = { ...button, width: target };
  const muted = { fontSize: size(12), color: colors.foregroundMuted };
  const title = { fontSize: size(14), fontWeight: "600", color: colors.foreground } as const;
  const message =
    error || state.status === "error"
      ? "Inbox unavailable"
      : isPending || loading || state.status === "loading"
        ? "Loading Inbox…"
        : null;

  function open(view: "tree" | "inbox", bucket?: Bucket) {
    // a fresh shortcut clears any search or filter left on the open screen
    const shortcut = String(Date.now());
    openScreen({ screenId: "tree", params: bucket ? { view, bucket, shortcut } : { view, shortcut } });
  }
  const tree = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Open Tree"
      onPress={() => open("tree")}
      style={({ pressed }) => ({ ...button, minWidth: target, gap: 7, opacity: pressed ? 0.6 : 1 })}
    >
      <Icon name="ListTree" size={16} color={colors.foregroundMuted} />
      {!expanded && !narrow ? <Text style={title}>Tree</Text> : null}
    </Pressable>
  );
  const toggle = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={expanded ? "Collapse summary" : "Expand summary"}
      accessibilityState={{ expanded }}
      onPress={() => state.setSummaryExpanded(!expanded)}
      style={({ pressed }) => ({ ...iconButton, backgroundColor: pressed ? colors.surface2 : "transparent" })}
    >
      <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={colors.foregroundMuted} />
    </Pressable>
  );
  function metric(bucket: Bucket) {
    const attention = bucket === "attention";
    const running = bucket === "running";
    const color = attention ? colors.statusWarning : running ? colors.statusSuccess : colors.foregroundMuted;
    return (
      <Pressable
        key={bucket}
        accessibilityRole="button"
        accessibilityLabel={`${labels[bucket]} ${totals[bucket]}`}
        onPress={() => open("inbox", bucket)}
        style={({ pressed }) => ({
          ...button,
          flexGrow: expanded ? 1 : 0,
          flexBasis: expanded ? 0 : "auto",
          flexShrink: 1,
          marginLeft: !expanded && attention ? "auto" : 0,
          paddingHorizontal: expanded ? 0 : narrow ? 2 : touch ? 5 : 8,
          flexDirection: expanded ? "column" : "row",
          minHeight: expanded ? 58 : target,
          gap: expanded ? 2 : 5,
          backgroundColor: pressed ? colors.surface2 : "transparent",
        })}
      >
        {expanded && !attention ? (
          <View style={{ position: "absolute", left: 0, top: 14, bottom: 14, width: 1, backgroundColor: colors.border }} />
        ) : null}
        <View style={{ ...row, gap: 4, flexShrink: 1 }}>
          {attention || bucket === "closed" ? (
            <Icon name={attention ? "CircleAlert" : "CircleDashed"} size={13} color={color} />
          ) : (
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                borderWidth: 1.5,
                borderColor: color,
                backgroundColor: running ? color : "transparent",
              }}
            />
          )}
          <Text style={{ ...muted, flexShrink: 1 }}>{labels[bucket]}</Text>
        </View>
        <Text
          style={{
            ...title,
            fontSize: size(expanded ? 21 : 14),
            color: !expanded && attention ? color : colors.foreground,
          }}
        >
          {totals[bucket]}
        </Text>
      </Pressable>
    );
  }
  if (!expanded || message) {
    return (
      <View
        onLayout={({ nativeEvent }) => setNarrow(nativeEvent.layout.width < size(320))}
        style={{
          ...row,
          paddingHorizontal: touch ? 5 : 10,
          paddingVertical: touch ? 1 : 3,
          borderBottomWidth: 1,
          borderColor: colors.border,
        }}
      >
        {tree}
        {message ? (
          <Pressable accessibilityRole="button" onPress={() => open("inbox")} style={{ ...button, flex: 1 }}>
            <Text style={muted}>{message}</Text>
          </Pressable>
        ) : (
          <>
            {metric("attention")}
            {metric("running")}
          </>
        )}
        {toggle}
      </View>
    );
  }
  return (
    <View
      style={{
        margin: touch ? 6 : 9,
        marginBottom: 5,
        padding: touch ? 3 : 6,
        paddingTop: 2,
        borderRadius: 11,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      <View style={row}>
        {tree}
        <Pressable
          accessibilityRole="button"
          onPress={() => open("inbox")}
          style={({ pressed }) => ({
            ...button,
            flex: 1,
            justifyContent: "flex-start",
            paddingHorizontal: 4,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text style={{ ...title, fontSize: size(touch ? 13 : 14), flexShrink: 1 }}>
            {`${totals.all} ${state.inboxSubagents ? "agent" : "main chat"}${totals.all === 1 ? "" : "s"}`}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => state.setInboxSubagents(!state.inboxSubagents)}
          style={({ pressed }) => ({ ...button, paddingHorizontal: 6, opacity: pressed ? 0.6 : 1 })}
        >
          <Text style={muted}>{state.inboxSubagents ? "Hide subagents" : "Show subagents"}</Text>
        </Pressable>
        {toggle}
      </View>
      <View style={{ ...row, borderTopWidth: 1, borderColor: colors.border, paddingTop: 2 }}>
        {BUCKETS.map(metric)}
      </View>
    </View>
  );
}
