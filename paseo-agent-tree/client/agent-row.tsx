import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { Pressable, Text, View } from "react-native";
import {
  backgroundCount,
  bucketOf,
  displayTitle,
  modelLabel,
  statusText,
  workspaceLine,
  type AgentFields,
  type TreeNode,
} from "../shared/tree";
import { scaledSize, type TextSize } from "../shared/settings";
import type { RenameSuggestion } from "../shared/rename-rpc";
import { RenameAction } from "./rename-action";

const INDENT = 18;

export interface RowOptions {
  readonly showModel: boolean;
  readonly showLastError: boolean;
  readonly compact: boolean;
  readonly dense: boolean;
  readonly textSize: TextSize;
  /** an archive button on every row; the narrow sidebar arms it with a long press instead */
  readonly inlineArchive: boolean;
}

// small targets in a narrow sidebar are easy to miss
const HIT_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };

function statusColor(theme: PluginTheme, agent: AgentFields): string {
  const bucket = bucketOf(agent);
  if (agent.status === "error") return theme.colors.statusDanger;
  if (bucket === "attention") return theme.colors.statusWarning;
  if (bucket === "running") return theme.colors.accent;
  if (bucket === "closed") return theme.colors.border;
  return theme.colors.foregroundMuted;
}

export interface AgentRowProps {
  readonly node: TreeNode;
  readonly depth: number;
  readonly theme: PluginTheme;
  readonly options: RowOptions;
  readonly now: number;
  /** the workspace the branch is filed under, so a child elsewhere can say where it lives */
  readonly workspaceKey: string;
  readonly collapsed: ReadonlySet<string>;
  readonly armedAgentId: string | null;
  readonly onToggle: (agentId: string) => void;
  readonly onArchive: (agentId: string) => void;
  readonly onOpen: ((agentId: string) => void) | undefined;
  readonly renameSuggestions: ReadonlyMap<string, RenameSuggestion> | undefined;
}

export function AgentRow(props: AgentRowProps) {
  const { node, depth, theme, options, now, workspaceKey, collapsed, armedAgentId } = props;
  const { agent } = node;
  const elsewhere = (agent.workspaceId ?? agent.cwd) !== workspaceKey;
  const isCollapsed = collapsed.has(node.id);
  const armed = armedAgentId === node.id;
  const title = displayTitle(agent);
  const status = statusText(agent, now);
  const attention = bucketOf(agent) === "attention";
  const background = backgroundCount(agent);
  const error = options.showLastError && agent.status === "error" ? agent.lastError : undefined;
  const placeLine = elsewhere ? workspaceLine(node.project.workspaceName ?? agent.cwd, agent) : null;
  const rowPadding = options.dense ? 4 : options.compact ? 10 : 7;
  const size = (base: number) => scaledSize(base, options.textSize);
  const suggestion = props.renameSuggestions?.get(agent.id);

  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        {node.children.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${isCollapsed ? "Expand" : "Collapse"} subagents of ${title}`}
            onPress={() => props.onToggle(node.id)}
            hitSlop={HIT_SLOP}
            style={{ paddingLeft: 6 + depth * INDENT, paddingRight: 4, paddingVertical: rowPadding }}
          >
            <Icon
              name={isCollapsed ? "ChevronRight" : "ChevronDown"}
              size={12}
              color={theme.colors.foregroundMuted}
            />
          </Pressable>
        ) : (
          <View style={{ width: 12 + 8 + depth * INDENT }} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open agent ${title}`}
          disabled={props.onOpen === undefined}
          onPress={() => props.onOpen?.(node.id)}
          onLongPress={options.inlineArchive ? undefined : () => props.onArchive(node.id)}
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingVertical: rowPadding,
            paddingRight: options.inlineArchive ? 0 : 12,
          }}
        >
          <View
            style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: statusColor(theme, agent) }}
          />
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: size(15),
              color: node.matched ? theme.colors.foreground : theme.colors.foregroundMuted,
              fontWeight: node.openTab ? "600" : "400",
            }}
          >
            {title}
          </Text>
          {isCollapsed && node.descendants > 0 ? (
            <Text style={{ fontSize: size(12), color: theme.colors.foregroundMuted }}>
              {`${node.descendants} subagent${node.descendants === 1 ? "" : "s"}`}
            </Text>
          ) : null}
          {node.openTab ? <Icon name="AppWindow" size={12} color={theme.colors.foregroundMuted} /> : null}
          {background > 0 ? (
            <View
              accessibilityLabel={`${background} background task${background === 1 ? "" : "s"} running`}
              style={{ flexDirection: "row", alignItems: "center", gap: 2 }}
            >
              <Icon name="Activity" size={11} color={theme.colors.accent} />
              <Text style={{ fontSize: size(12), color: theme.colors.accent }}>{background}</Text>
            </View>
          ) : null}
          {options.showModel && !options.compact ? (
            <Text style={{ fontSize: size(12), color: theme.colors.foregroundMuted }}>{modelLabel(agent)}</Text>
          ) : null}
          <Text
            style={{
              fontSize: size(12),
              color: attention ? theme.colors.statusWarning : theme.colors.foregroundMuted,
              textAlign: "right",
            }}
          >
            {status}
          </Text>
        </Pressable>
        {options.inlineArchive || armed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={armed ? `Confirm archiving ${title}` : `Archive ${title}`}
            onPress={() => props.onArchive(node.id)}
            hitSlop={HIT_SLOP}
            style={{ paddingHorizontal: 10, paddingVertical: rowPadding }}
          >
            <Icon
              name={armed ? "Check" : "Archive"}
              size={13}
              color={armed ? theme.colors.statusDanger : theme.colors.foregroundMuted}
            />
          </Pressable>
        ) : null}
      </View>
      {error !== undefined && error !== "" ? (
        <Text
          numberOfLines={2}
          style={{
            fontSize: size(12),
            color: theme.colors.statusDanger,
            paddingLeft: 32 + depth * INDENT,
            paddingRight: 12,
            paddingBottom: 4,
          }}
        >
          {error}
        </Text>
      ) : null}
      {placeLine !== null ? (
        <Text
          numberOfLines={1}
          style={{
            fontSize: size(12),
            color: theme.colors.foregroundMuted,
            paddingLeft: 32 + depth * INDENT,
            paddingRight: 12,
            paddingBottom: 4,
          }}
        >
          {placeLine}
        </Text>
      ) : null}
      {suggestion && suggestion.oldTitle === agent.title && !agent.archivedAt ? (
        <RenameAction key={suggestion.turnId} suggestion={suggestion} theme={theme} fontSize={size(13)} indent={32 + depth * INDENT} />
      ) : null}
      {isCollapsed
        ? null
        : node.children.map((child) => (
            <AgentRow key={child.id} {...props} node={child} depth={depth + 1} />
          ))}
    </>
  );
}
