import { directoryName, type AgentEntry } from "../shared/tree";
import type { Directory } from "./use-directory";

// a handoff can run in a different checkout from the one it is grouped under
export function workspaceContext({ agent, project }: AgentEntry, directory: Directory) {
  const id = agent.workspaceId;
  const actual = id ? directory.workspaces.get(id) : undefined;
  return {
    project: directory.projects.get(project.projectKey) ?? actual?.projectName ?? project.projectName,
    workspace: {
      name: actual?.name || project.workspaceName || directoryName(agent.cwd),
      workspaceId: id ?? null,
      branch: actual?.branch ?? project.checkout?.currentBranch ?? null,
      additions: actual?.additions ?? 0,
      deletions: actual?.deletions ?? 0,
    },
  };
}
