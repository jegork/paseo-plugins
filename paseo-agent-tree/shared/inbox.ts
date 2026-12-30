import { bucketOf, type Bucket, type ProjectGroup, type TreeNode, type WorkspaceGroup } from "./tree";

export interface InboxItem {
  node: TreeNode;
  project: ProjectGroup;
  workspace: WorkspaceGroup;
  parent: InboxItem | null;
}

// the tree already resolved missing parents, cycles, and cross-workspace handoffs
export function groupInbox(tree: readonly ProjectGroup[]) {
  const groups: Record<Bucket, InboxItem[]> = { attention: [], running: [], idle: [], closed: [] };
  function visit(item: InboxItem) {
    const { node, project, workspace } = item;
    if (node.matched) groups[bucketOf(node.agent)].push(item);
    for (const child of node.children) visit({ node: child, project, workspace, parent: item });
  }
  function addWorkspace(project: ProjectGroup, workspace: WorkspaceGroup) {
    for (const node of workspace.nodes) visit({ node, project, workspace, parent: null });
    for (const node of workspace.older) visit({ node, project, workspace, parent: null });
  }
  for (const project of tree) {
    for (const workspace of project.workspaces) addWorkspace(project, workspace);
    for (const workspace of project.olderWorkspaces) addWorkspace(project, workspace);
  }
  return groups;
}
