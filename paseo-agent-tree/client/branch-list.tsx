import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { Pressable, Text, View } from "react-native";
import { scaledSize } from "../shared/settings";
import type { ProjectGroup, WorkspaceGroup } from "../shared/tree";
import { AgentRow, type RowOptions } from "./agent-row";
import type { PrBadge } from "./use-pr-badges";

type MetaOptions = Pick<RowOptions, "theme" | "textSize">;

export function PrLabel({ badge, options }: { badge: PrBadge; options: MetaOptions }) {
  const { colors } = options.theme;
  const color =
    badge.state === "closed" ? colors.statusDanger : badge.state === "draft" ? colors.foregroundMuted : colors.statusSuccess;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name={badge.state === "merged" ? "GitMerge" : "GitPullRequest"} size={13} color={color} />
      <Text style={{ color, fontSize: scaledSize(12, options.textSize) }}>{badge.label}</Text>
    </View>
  );
}

export interface WorkspaceOptions {
  options: RowOptions;
  badges: ReadonlyMap<string, PrBadge>;
  showDiffStats: boolean;
}

export function WorkspaceMeta({
  workspace,
  options,
  badges,
  showDiffStats,
  summary,
  wrapBranch,
}: Omit<WorkspaceOptions, "options"> & {
  options: MetaOptions;
  summary?: boolean;
  wrapBranch?: boolean;
  workspace: Pick<WorkspaceGroup, "workspaceId" | "branch" | "additions" | "deletions">;
}) {
  const { colors } = options.theme;
  const { workspaceId, branch, additions, deletions } = workspace;
  const badge = workspaceId ? badges.get(workspaceId) : undefined;
  const fontSize = scaledSize(12, options.textSize);
  const diff = showDiffStats && (additions !== 0 || deletions !== 0);
  if (!branch && !badge && !diff) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 10, rowGap: 4 }}>
      {branch && !(summary && badge) ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, maxWidth: "100%" }}>
          <Icon name="GitBranch" size={13} color={colors.foregroundMuted} />
          <Text numberOfLines={wrapBranch ? undefined : 1} style={{ flexShrink: 1, fontSize, color: colors.foregroundMuted }}>
            {branch}
          </Text>
        </View>
      ) : null}
      {badge ? <PrLabel badge={badge} options={options} /> : null}
      {diff ? (
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Text style={{ fontSize, color: colors.statusSuccess }}>{`+${additions.toLocaleString()}`}</Text>
          <Text style={{ fontSize, color: colors.statusDanger }}>{`−${deletions.toLocaleString()}`}</Text>
        </View>
      ) : null}
    </View>
  );
}

interface BranchListProps extends WorkspaceOptions {
  tree: readonly ProjectGroup[];
  collapsed: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onOlder: (key: string) => void;
  onPin: (workspaceId: string, pinned: boolean) => void;
  pinning: boolean;
  armedWorkspaceId: string | null;
  /** what archiving the armed workspace would interrupt or delete */
  archiveRisks: readonly string[];
  archivingWorkspace: boolean;
  onArchiveWorkspace: (workspaceId: string | null) => void;
  confirmArchiveWorkspace: (workspaceId: string) => void;
}

export function BranchList(props: BranchListProps) {
  const { options, tree, collapsed, expanded, onToggle, onOlder } = props;
  const { compact, theme, textSize, dense } = options;
  const { colors } = theme;
  const caption = { fontSize: scaledSize(12, textSize), color: colors.foregroundMuted };
  const target = options.touch ? 44 : dense ? 28 : 32;
  function disclosure(key: string, title: string) {
    const open = expanded.has(key);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => onOlder(key)}
        style={{ flexDirection: "row", gap: 7, alignItems: "center", minHeight: target, paddingLeft: 23 }}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
        <Text style={{ ...caption, flexShrink: 1 }}>{title}</Text>
      </Pressable>
    );
  }
  function workspaceRow(project: ProjectGroup, workspace: WorkspaceGroup) {
    const key = `${project.key}/${workspace.key}`;
    const folded = collapsed.has(key);
    const older = `older:${key}`;
    const id = workspace.workspaceId;
    const renderNodes = (nodes: WorkspaceGroup["nodes"]) =>
      nodes.map((node) => (
        <AgentRow
          key={node.id}
          node={node}
          options={options}
          workspaceKey={workspace.key}
          depth={0}
          last={false}
          collapsed={collapsed}
          onToggle={onToggle}
        />
      ));
    return (
      <View
        key={key}
        style={{ paddingTop: dense ? 0 : 2, paddingBottom: dense ? 4 : 6, borderBottomWidth: 1, borderColor: colors.border }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", marginBottom: folded ? 0 : dense ? 2 : 4 }}>
          <View style={{ flex: 1 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${folded ? "Expand" : "Collapse"} ${workspace.name}`}
              accessibilityState={{ expanded: !folded }}
              onPress={() => onToggle(key)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                minHeight: target,
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={16} color={colors.foregroundMuted} />
              <Text
                numberOfLines={2}
                style={{ flex: 1, fontWeight: "600", color: colors.foreground, fontSize: scaledSize(14, textSize) }}
              >
                {workspace.name}
              </Text>
              <Text style={caption}>{workspace.count}</Text>
            </Pressable>
            <View style={{ paddingLeft: 23 }}>
              <WorkspaceMeta {...props} workspace={workspace} summary={compact && !folded} />
            </View>
          </View>
          {id !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Archive workspace ${workspace.name}`}
              disabled={props.archivingWorkspace}
              onPress={() => props.onArchiveWorkspace(props.armedWorkspaceId === id ? null : id)}
              style={{ width: target, minHeight: target, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name="Archive" size={14} color={colors.foregroundMuted} />
            </Pressable>
          ) : null}
          {id !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${workspace.pinned ? "Unpin" : "Pin"} ${workspace.name}`}
              disabled={props.pinning}
              onPress={() => props.onPin(id, !workspace.pinned)}
              style={{ width: target, minHeight: target, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name="Pin" size={14} color={workspace.pinned ? colors.statusSuccess : colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
        {id !== null && props.armedWorkspaceId === id ? (
          <View style={{ paddingLeft: 23 }}>
            {props.archiveRisks.length > 0 ? (
              <Text style={{ fontSize: scaledSize(12, textSize), color: colors.statusWarning }}>
                {`This workspace has ${props.archiveRisks.join(", ")}`}
              </Text>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Confirm archiving workspace ${workspace.name}`}
                disabled={props.archivingWorkspace}
                onPress={() => props.confirmArchiveWorkspace(id)}
                style={{ minHeight: 44, justifyContent: "center" }}
              >
                <Text style={{ fontSize: scaledSize(13, textSize), fontWeight: "600", color: colors.statusDanger }}>
                  {props.archivingWorkspace ? "Archiving…" : "Confirm: archive workspace"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={props.archivingWorkspace}
                onPress={() => props.onArchiveWorkspace(null)}
                style={{ minHeight: 44, justifyContent: "center" }}
              >
                <Text style={{ fontSize: scaledSize(13, textSize), color: colors.foreground }}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        {!folded ? (
          <>
            {renderNodes(workspace.nodes)}
            {expanded.has(older) ? renderNodes(workspace.older) : null}
            {workspace.older.length ? disclosure(older, `Older (${workspace.older.length})`) : null}
          </>
        ) : null}
      </View>
    );
  }
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
      {tree.map((project) => {
        const older = `older:${project.key}`;
        const onlyOlder = project.workspaces.length === 0;
        const open = onlyOlder ? expanded.has(older) : !collapsed.has(project.key);
        return (
          <View key={project.key}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={`${open ? "Collapse" : "Expand"} project ${project.name}`}
              onPress={() => onlyOlder ? onOlder(older) : onToggle(project.key)}
              style={({ pressed }) => ({
                flexDirection: "row",
                minHeight: target,
                alignItems: "center",
                gap: 7,
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Icon name={open ? "ChevronDown" : "ChevronRight"} size={16} color={colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ ...caption, flexShrink: 1, fontWeight: "500" }}>
                {project.name}
              </Text>
              <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
              {onlyOlder ? <Text style={caption}>Older</Text> : null}
              {!open ? <Text style={caption}>{project.count}</Text> : null}
            </Pressable>
            {open ? (
              <>
                {project.workspaces.map((workspace) => workspaceRow(project, workspace))}
                {!onlyOlder && project.olderWorkspaces.length
                  ? disclosure(older, `Older workspaces (${project.olderWorkspaces.length})`)
                  : null}
                {expanded.has(older) ? project.olderWorkspaces.map((workspace) => workspaceRow(project, workspace)) : null}
              </>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}
