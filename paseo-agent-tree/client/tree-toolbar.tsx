import { Icon } from "@getpaseo/plugin/client/react-native";
import { useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { EnvironmentTab } from "../shared/environments";
import type { OpenState } from "../shared/open-state";
import { scaledSize } from "../shared/settings";
import { BUCKETS, type Bucket } from "../shared/tree";
import type { RowOptions } from "./agent-row";
import { EnvironmentTabs } from "./environment-tabs";

const labels = { all: "All agents", attention: "Needs you", running: "Running", idle: "Idle", closed: "Closed" };

type Menu = "filter" | "more";
interface ToolbarProps {
  options: RowOptions;
  host: string;
  view: OpenState["view"];
  onView: (view: OpenState["view"]) => void;
  showSubagents: boolean;
  onShowSubagents: (show: boolean) => void;
  query: string;
  onQuery: (query: string) => void;
  bucket: Bucket | null;
  onBucket: (bucket: Bucket | null) => void;
  totals: Record<Bucket | "all", number>;
  tabs: readonly EnvironmentTab[];
  environment: string;
  onEnvironment: (id: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
  onSettings: () => void;
  collapse: { all: boolean; toggle: () => void } | null;
  children: ReactNode;
}

export function TreeToolbar(props: ToolbarProps) {
  const { options, view, query, onQuery, tabs, environment, bucket, totals, collapse } = props;
  const { compact, theme, textSize } = options;
  const { colors } = theme;
  const [menu, setMenu] = useState<Menu | null>(null);
  const [search, setSearch] = useState(false);
  const size = (n: number) => scaledSize(n, textSize);
  const target = compact ? 44 : 36;
  const line = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
  const control = { ...line, minHeight: target, borderRadius: 8, paddingHorizontal: 9 };
  const inset = (target - 28) / 2;
  const verticalHitSlop = { top: inset, bottom: inset };
  const button = { ...line, minHeight: 28, borderRadius: 6, justifyContent: "center" } as const;
  const iconButton = { ...button, width: 28, margin: inset };
  const chip = { ...button, minWidth: 44, paddingHorizontal: 6, marginVertical: inset };
  const chipText = { fontSize: size(12), color: colors.foregroundMuted };
  const muted = { fontSize: size(13), color: colors.foregroundMuted };
  const input = (
    <View style={{ ...control, flex: 1, backgroundColor: colors.surface2 }}>
      <Icon name="Search" size={16} color={colors.foregroundMuted} />
      <TextInput
        value={query}
        onChangeText={onQuery}
        autoFocus={compact}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="Search agents, projects, models"
        placeholderTextColor={colors.foregroundMuted}
        accessibilityLabel="Filter agents"
        style={{ flex: 1, minWidth: 0, fontSize: size(compact ? 15 : 13), color: colors.foreground, padding: 0 }}
      />
      {query ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear filter"
          onPress={() => onQuery("")}
          style={{ minWidth: target, minHeight: target, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="X" size={15} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
  function toggle(next: Menu) {
    setMenu(menu === next ? null : next);
  }
  const searching = search || query.length > 0;
  const showAttention = view === "tree" && totals.attention > 0 && (!compact || !tabs.length);
  const showSummary = view === "tree" && (!compact || !tabs.length);
  const collapseLabel = collapse?.all ? "Expand all" : "Collapse all";
  return (
    <View
      style={{
        gap: compact ? 2 : 6,
        paddingTop: compact ? 4 : 10,
        paddingBottom: tabs.length ? 0 : 6,
        borderBottomWidth: 1,
        borderColor: colors.border,
      }}
    >
      <View style={{ ...line, gap: compact ? 0 : 10, flexWrap: "wrap" }}>
        <View style={{ ...line, gap: 0, minHeight: target, paddingHorizontal: 2 }}>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: compact ? 6 : 2,
              bottom: compact ? 6 : 2,
              borderRadius: 8,
              backgroundColor: colors.surface1,
            }}
          />
          {(["tree", "inbox"] as const).map((id) => (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected: view === id }}
              hitSlop={verticalHitSlop}
              onPress={() => {
                setMenu(null);
                props.onView(id);
              }}
              style={({ pressed }) => ({
                ...button,
                minWidth: target,
                paddingHorizontal: compact ? 7 : 12,
                backgroundColor: view === id || pressed ? colors.surface2 : "transparent",
              })}
            >
              {!compact ? (
                <Icon
                  name={id === "tree" ? "ListTree" : "Inbox"}
                  size={16}
                  color={view === id ? colors.foreground : colors.foregroundMuted}
                />
              ) : null}
              <Text
                style={{
                  color: view === id ? colors.foreground : colors.foregroundMuted,
                  fontSize: size(13),
                  fontWeight: view === id ? "600" : "400",
                }}
              >
                {id === "tree" ? "Tree" : "Inbox"}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flex: 1 }} />
        {compact && collapse && tabs.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={collapseLabel}
            onPress={collapse.toggle}
            hitSlop={inset}
            style={({ pressed }) => ({ ...iconButton, backgroundColor: pressed ? colors.surface2 : "transparent" })}
          >
            <Icon name={collapse.all ? "ChevronsUpDown" : "ChevronsDownUp"} size={15} color={colors.foregroundMuted} />
          </Pressable>
        ) : null}
        {compact ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={searching ? "Close search" : "Search agents"}
            onPress={() => {
              setSearch(!searching);
              onQuery("");
              setMenu(null);
            }}
            hitSlop={inset}
            style={({ pressed }) => ({ ...iconButton, backgroundColor: pressed ? colors.surface2 : "transparent" })}
          >
            <Icon name={searching ? "X" : "Search"} size={16} color={colors.foregroundMuted} />
          </Pressable>
        ) : (
          <View style={{ flexDirection: "row", width: "36%" }}>{input}</View>
        )}
        {(["filter", "more"] as const).map((id) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={id === "filter" ? (view === "inbox" ? "Inbox filters" : "Filter by status") : "More actions"}
            accessibilityState={{ expanded: menu === id }}
            onPress={() => toggle(id)}
            hitSlop={inset}
            style={({ pressed }) => ({
              ...iconButton,
              backgroundColor: menu === id || pressed ? colors.surface2 : "transparent",
            })}
          >
            <Icon
              name={id === "filter" ? "ListFilter" : "Ellipsis"}
              size={16}
              color={menu === id ? colors.foreground : colors.foregroundMuted}
            />
          </Pressable>
        ))}
      </View>
      {compact && searching ? <View style={line}>{input}</View> : null}
      {tabs.length || showSummary || bucket ? (
        <View style={{ ...line, gap: compact ? 3 : 8 }}>
          {tabs.length ? (
            <View style={{ flex: 1, minWidth: 0 }}>
              <EnvironmentTabs
                tabs={tabs}
                active={environment}
                theme={theme}
                compact={compact}
                fontSize={size(13)}
                onSelect={(id) => {
                  props.onEnvironment(id);
                  setMenu(null);
                }}
              />
            </View>
          ) : null}
          {bucket || showAttention ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={bucket ? "Clear status filter" : `${totals.attention} need you`}
              onPress={() => {
                props.onBucket(bucket ? null : "attention");
                setMenu(null);
              }}
              hitSlop={verticalHitSlop}
              style={{ ...chip, backgroundColor: colors.surface2 }}
            >
              <Icon name={bucket ? "X" : "CircleAlert"} size={14} color={bucket ? colors.foreground : colors.statusWarning} />
              <Text style={{ ...chipText, fontWeight: "500", color: bucket ? colors.foreground : colors.statusWarning }}>
                {bucket ? labels[bucket] : `${totals.attention} need${totals.attention === 1 ? "s" : ""} you`}
              </Text>
            </Pressable>
          ) : null}
          {!tabs.length ? <View style={{ flex: 1 }} /> : null}
          {showSummary && (!compact || (!bucket && !showAttention)) ? (
            <Text numberOfLines={1} style={{ ...muted, flexShrink: 1 }}>{`${totals.all} agents on ${props.host}`}</Text>
          ) : null}
          {collapse && showSummary ? (
            <Pressable accessibilityRole="button" onPress={collapse.toggle} style={{ ...control, paddingHorizontal: 4 }}>
              <Text style={{ ...muted, color: colors.statusSuccess, fontSize: size(12) }}>{collapseLabel}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {menu === "filter" ? (
        <View style={{ ...line, gap: 0, columnGap: 3, flexWrap: "wrap" }}>
          {(["all", ...BUCKETS] as const).map((id) => {
            const selected = id === (bucket ?? "all");
            return (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  props.onBucket(id === "all" ? null : id);
                  setMenu(null);
                }}
                hitSlop={verticalHitSlop}
                style={({ pressed }) => ({ ...chip, backgroundColor: selected || pressed ? colors.surface2 : "transparent" })}
              >
                <Text
                  style={{ ...chipText, color: selected ? colors.foreground : colors.foregroundMuted }}
                >{`${id === "all" && view === "inbox" && !props.showSubagents ? "Main chats" : labels[id]} ${totals[id]}`}</Text>
              </Pressable>
            );
          })}
          {view === "inbox" ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel="Show subagents"
              accessibilityState={{ checked: props.showSubagents }}
              onPress={() => props.onShowSubagents(!props.showSubagents)}
              hitSlop={verticalHitSlop}
              style={chip}
            >
              <Icon
                name={props.showSubagents ? "SquareCheck" : "Square"}
                size={16}
                color={props.showSubagents ? colors.statusSuccess : colors.foregroundMuted}
              />
              <Text style={{ ...chipText, color: colors.foreground }}>Show subagents</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {menu === "more" ? (
        <View style={{ ...line, flexWrap: "wrap" }}>
          <Pressable accessibilityRole="button" disabled={props.refreshing} onPress={props.onRefresh} style={control}>
            <Icon name="RefreshCw" size={15} color={colors.foregroundMuted} />
            <Text style={muted}>{props.refreshing ? "Refreshing…" : "Refresh"}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={props.onSettings} style={control}>
            <Icon name="Settings" size={15} color={colors.foregroundMuted} />
            <Text style={muted}>Tree settings</Text>
          </Pressable>
          {props.children}
          {compact ? <Text style={muted}>{`${totals.all} agents on ${props.host} · Long press an agent to archive`}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}
