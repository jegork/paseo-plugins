import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { Pressable, Text, View } from "react-native";
import {
  backgroundCount,
  bucketOf,
  displayTitle,
  formatAge,
  modelLabel,
  stateLabel,
  waitingSince,
  workspaceLine,
  type AgentFields,
  type TreeNode,
} from "../shared/tree";
import { scaledSize, type TextSize } from "../shared/settings";
import type { RenameSuggestion } from "../shared/rename-rpc";
import { RenameAction } from "./rename-action";

export interface RowOptions {
  theme: PluginTheme;
  now: number;
  showModel: boolean;
  showLastError: boolean;
  compact: boolean;
  touch: boolean;
  dense: boolean;
  textSize: TextSize;
  armedAgentId: string | null;
  archiving: boolean;
  onArchive: (id: string | null) => void;
  confirmArchive: (id: string) => void;
  onOpen: ((agentId: string) => void) | undefined;
  renameSuggestions: ReadonlyMap<string, RenameSuggestion> | undefined;
}

export function agentState(agent: AgentFields, { theme, now }: Pick<RowOptions, "theme" | "now">) {
  const colors = theme.colors;
  const bucket = bucketOf(agent);
  const attention = bucket === "attention";
  const color =
    agent.status === "error"
      ? colors.statusDanger
      : attention
        ? colors.statusWarning
        : bucket === "running"
          ? colors.statusSuccess
          : colors.foregroundMuted;
  const reason = stateLabel(agent);
  const label = reason.charAt(0).toUpperCase() + reason.slice(1);
  const age = formatAge(waitingSince(agent), now);
  const marker = (
    <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
      {attention ? (
        <Icon
          name={
            (agent.pendingPermissions?.length ?? 0) > 0 || agent.attentionReason === "permission" ? "LockKeyhole" : "CircleAlert"
          }
          color={color}
          size={15}
        />
      ) : bucket === "closed" ? (
        <Icon name="CircleDashed" color={color} size={12} />
      ) : (
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            borderWidth: 1.5,
            borderColor: color,
            backgroundColor: bucket === "running" ? color : "transparent",
          }}
        />
      )}
    </View>
  );
  return { marker, color, label, age, attention };
}

export function AgentFlags({ node, options }: { node: TreeNode; options: RowOptions }) {
  const count = backgroundCount(node.agent);
  const { colors } = options.theme;
  return (
    <>
      {node.openTab ? <Icon name="AppWindow" size={13} color={colors.foregroundMuted} /> : null}
      {count > 0 ? (
        <View
          accessibilityLabel={`${count} background tasks running`}
          style={{ flexDirection: "row", alignItems: "center", gap: 3 }}
        >
          <Icon name="Activity" size={13} color={colors.statusSuccess} />
          <Text style={{ color: colors.statusSuccess, fontSize: scaledSize(12, options.textSize) }}>{count}</Text>
        </View>
      ) : null}
    </>
  );
}

export function AgentActions({ node, options, indent }: { node: TreeNode; options: RowOptions; indent: number }) {
  const { agent } = node;
  const { armedAgentId, archiving, onArchive, theme, textSize } = options;
  const suggestion = options.renameSuggestions?.get(node.id);
  const fontSize = scaledSize(13, textSize);
  return (
    <>
      {armedAgentId === node.id ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", paddingLeft: indent, gap: 12 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Confirm archiving ${displayTitle(agent)}`}
            disabled={archiving}
            onPress={() => options.confirmArchive(node.id)}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            <Text style={{ fontSize, fontWeight: "600", color: theme.colors.statusDanger }}>Confirm archive</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => onArchive(null)}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            <Text style={{ fontSize, color: theme.colors.foreground }}>Cancel</Text>
          </Pressable>
        </View>
      ) : null}
      {suggestion && suggestion.oldTitle === agent.title && !agent.archivedAt ? (
        <RenameAction key={suggestion.turnId} suggestion={suggestion} theme={theme} fontSize={fontSize} indent={indent} />
      ) : null}
    </>
  );
}

interface AgentRowProps {
  node: TreeNode;
  depth: number;
  last: boolean;
  options: RowOptions;
  workspaceKey: string;
  collapsed: ReadonlySet<string>;
  onToggle: (agentId: string) => void;
}

export function AgentRow(props: AgentRowProps) {
  const { node, depth, last, options, workspaceKey, collapsed, onToggle } = props;
  const { agent } = node;
  const { theme, compact, dense, onOpen, onArchive, textSize } = options;
  const { colors } = theme;
  const size = (base: number) => scaledSize(base, textSize);
  const title = displayTitle(agent);
  const { marker, label, color, attention, age } = agentState(agent, options);
  const elsewhere = (agent.workspaceId ?? agent.cwd) !== workspaceKey;
  const place = elsewhere ? workspaceLine(node.project.workspaceName ?? agent.cwd, agent) : null;
  const error = options.showLastError && agent.status === "error" ? agent.lastError : undefined;
  const folded = collapsed.has(node.id);
  const parent = node.children.length > 0;
  const subagents = parent ? `, ${node.descendants} subagent${node.descendants === 1 ? "" : "s"}` : "";
  const ageInCaption = compact && attention && !parent;
  const minHeight = options.touch ? 44 : dense ? 28 : 32;
  // share one tap target between the chevron and status marker instead of reserving a blank column
  const chevron = 16;
  const gap = 6;
  const markerInset = chevron + gap;
  const titleInset = markerInset + 16 + gap;
  // cap indentation so long handoff chains still leave room for a title
  const step = compact ? 12 : 14;
  const maxDepth = compact ? 3 : 7;
  const inset = Math.min(depth, maxDepth) * step;
  const rail = inset + chevron / 2;
  const parentRail = Math.min(depth - 1, maxDepth) * step + chevron / 2;
  const caption = { fontSize: size(12), color: colors.foregroundMuted };
  return (
    <View>
      {depth > 0 && !last ? (
        <View style={{ position: "absolute", top: 0, bottom: 0, left: parentRail, width: 1, backgroundColor: colors.border }} />
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: inset }}>
        {depth > 0 ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 0,
              height: "50%",
              left: parentRail,
              width: Math.max(1, rail - parentRail + (parent ? -7 : markerInset - chevron / 2 - 2)),
              borderLeftWidth: 1,
              borderBottomWidth: 1,
              borderBottomLeftRadius: 7,
              borderColor: colors.border,
            }}
          />
        ) : null}
        {parent && !folded ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: rail,
              top: "50%",
              marginTop: 9,
              bottom: 0,
              width: 1,
              backgroundColor: colors.border,
            }}
          />
        ) : null}
        {parent ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !folded }}
            accessibilityLabel={`${folded ? "Expand" : "Collapse"} subagents of ${title}`}
            onPress={() => onToggle(node.id)}
            style={({ pressed }) => ({
              width: titleInset,
              minHeight,
              flexDirection: "row",
              gap,
              alignItems: "center",
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={chevron} color={colors.foregroundMuted} />
            {marker}
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open agent ${title}, ${label}${subagents}, ${age}`}
          accessibilityHint="Long press to archive"
          disabled={!onOpen}
          onPress={() => onOpen?.(node.id)}
          onLongPress={() => onArchive(node.id)}
          style={({ pressed }) => ({
            flex: 1,
            minHeight,
            flexDirection: "row",
            alignItems: "center",
            gap,
            borderRadius: 7,
            backgroundColor: pressed ? colors.surface2 : "transparent",
            paddingLeft: parent ? 0 : markerInset,
            paddingVertical: dense ? 2 : 4,
          })}
        >
          {parent ? null : marker}
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                numberOfLines={compact ? 3 : 2}
                style={{
                  flexShrink: 1,
                  fontSize: size(13),
                  fontWeight: node.openTab ? "500" : "400",
                  color: node.matched ? colors.foreground : colors.foregroundMuted,
                }}
              >
                {title}
              </Text>
              <AgentFlags node={node} options={options} />
            </View>
            {compact && attention ? (
              <Text style={{ ...caption, color }}>{ageInCaption && age ? `${label} · ${age}` : label}</Text>
            ) : null}
            {error ? (
              <Text numberOfLines={2} style={{ ...caption, color: colors.statusDanger }}>
                {error}
              </Text>
            ) : null}
            {place ? (
              <Text numberOfLines={2} style={caption}>
                {place}
              </Text>
            ) : null}
          </View>
          {compact ? null : (
            <Text style={{ fontSize: size(12), color, width: 120 }} numberOfLines={2}>
              {label}
            </Text>
          )}
          {options.showModel && !compact ? (
            <Text style={{ ...caption, width: 104 }} numberOfLines={1}>
              {modelLabel(agent)}
            </Text>
          ) : null}
          {parent ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Icon name="Network" size={14} color={colors.foregroundMuted} />
              <Text style={caption}>{node.descendants}</Text>
            </View>
          ) : null}
          {ageInCaption ? null : (
            <Text style={{ ...caption, textAlign: "right", minWidth: compact ? 30 : 38 }}>{age}</Text>
          )}
        </Pressable>
        {compact ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Archive ${title}`}
            onPress={() => onArchive(node.id)}
            style={{ width: 34, minHeight, justifyContent: "center", alignItems: "center" }}
          >
            <Icon name="Archive" size={14} color={colors.foregroundMuted} />
          </Pressable>
        )}
      </View>
      <AgentActions node={node} options={options} indent={inset + titleInset} />
      {!folded &&
        node.children.map((child, index) => (
          <AgentRow key={child.id} {...props} node={child} depth={depth + 1} last={index === node.children.length - 1} />
        ))}
    </View>
  );
}
